import Link from "next/link";
import { ClosedStage } from "@/components/ClosedStage";
import { Step0Required } from "@/components/Step0Required";
import { isStep0Ready } from "@/server/gates";
import { STAGES, isStageOpen } from "@/lib/stages";
import { ExportButton } from "@/components/ExportButton";
import { NextStepBar } from "@/components/NextStepBar";
import { StepGuide } from "@/components/StepGuide";
import { loadSeals } from "@/server/seals";
import { sealOn, SEAL_LABEL } from "@/lib/seals";
import { BiasReport } from "@/components/BiasReport";
import { VagueList } from "@/components/VagueList";
import { stepGate } from "@/lib/gates";
import { loadGateCtx } from "@/server/gates";
import { requireCustomer } from "@/lib/session";
import { runVagueCheck } from "./actions";
import { fmtMeeting } from "@/lib/meetings";
import { lastAiError, lastReviewNotice } from "@/server/aiGuard";
import { AiNotice } from "@/components/AiNotice";
import { loadMeetingAfter } from "@/server/meetingNext";
import { MeetingNextBlock } from "@/components/MeetingNext";
import { editedAfterReview } from "@/server/reviewedText";
import { LoadFailed } from "@/components/LoadFailed";

export const maxDuration = 300; // AIの下書き（資料・URLの読み込みを含む）が画面側の待ち時間より先に打ち切られないように

export default async function Page() {
  const { supabase, company, user } = await requireCustomer();
  if (!isStageOpen(STAGES.find((x) => x.key === "merge")!, company.status)) return <ClosedStage stageKey="merge" status={company.status} />;
  if (!(await isStep0Ready(supabase, company.id))) return <Step0Required stageKey="merge" />;
  if (company.status === "week1_2") {
    const { data: pg, error: pgErr } = await supabase.from("v_divergence_progress").select("pair_count").eq("company_id", company.id).maybeSingle();
    const n = pg?.pair_count ?? 0;
    // いったんレビューを始めた会社は、却下で20組を割っても画面を閉じない（「却下した組」から戻せるように）
    const { count: started, error: startedErr } = n < 20 ? await supabase.from("row_diagnoses").select("row_id, sheet_rows!inner(company_id)", { count: "exact", head: true }).eq("sheet_rows.company_id", company.id) : { count: 1, error: null };
    // 組の数を読めなかっただけのときに「あと20組」「まだ開いていません」と出さない
    if (n < 20 && !started && (pgErr || startedErr)) { console.error("sheet/merge gate", pgErr?.code, startedErr?.code); return <LoadFailed stageKey="merge" />; }
    if (n < 20 && !started) return <ClosedStage stageKey="merge" status={company.status} note={`STEP 1 で、提供価値と体験価値の組があと${20 - n}組そろうと開きます（いま${n}組）。`} go={{ href: "/sheet/diverge", label: "STEP 1 で組を足す →" }} />;
  }
  const [{ data: rows, error: rowsErr }, { data: diags, error: diagsErr }, ctx, meeting] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq, facet, target, value_raw, experience_value_v1, experience_value, status, created_at, created_by, target_tag").eq("company_id", company.id).in("status", ["active", "dropped", "held"]).order("seq"),
    supabase.from("row_diagnoses").select("row_id, vague_score, issues, suggestion_value, suggestion_experience, resolved, checked_at, redraft_history, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id),
    loadGateCtx(supabase, company.id, company.status),
    loadMeetingAfter(supabase, company.id, "merge"),
  ]);
  // 読めないまま進むと、組が無い・決めた組が「レビュー前」に戻ったように見える
  if (rowsErr || diagsErr) { console.error("sheet/merge load", rowsErr?.code, diagsErr?.code); return <LoadFailed stageKey="merge" />; }
  // 確認セッション①の日程が決まっている・候補日が届いているのに「日程はご連絡します」と出さない（左メニューの日付と食い違うため）
  const meetingNote = meeting?.failed ? "" : meeting && !meeting.held && meeting.at ? `日程は ${fmtMeeting(meeting.at)} です。` : (meeting?.candidates.length ?? 0) > 1 ? "候補日が届いています。ホームで、御社の担当者（主担当）が1つ選んでください。" : meeting?.passed ? "予定の日時を過ぎました。" : undefined;
  const gate = stepGate("merge", ctx, meetingNote);
  const aiErr = await lastAiError(supabase, company.id, "vague_check.run");
  // 押したあと何が起きたかを、ボタンのそばに出す（AIのエラーが出ているときは出さない）
  const reviewed = aiErr ? null : await lastReviewNotice(supabase, company.id, user.id);
  // 「この組だけAIに頼む」の失敗（30分たったら出さない）
  const redraftErr = await lastAiError(supabase, company.id, "vague_check.redraft", { maxAgeMin: 30 });
  const seals = await loadSeals(supabase, company.id);
  // STEP 1・2 で体験価値を直すと STEP 5 の体験価値（確認セッション②）にもそろうので、そちらの封も見る
  const sealLabel = (at: string, exp?: string | null) => { const x = sealOn(seals, "sheet_rows.value_raw", at) ?? (exp ? sealOn(seals, "sheet_rows.experience_value", at) : null); return x ? SEAL_LABEL[x.session] : null; };
  const active = (rows ?? []).filter((r) => r.status === "active").map((r) => ({ ...r, sealed: sealLabel(r.created_at, r.experience_value), valueSealed: !!sealOn(seals, "sheet_rows.value_raw", r.created_at) }));
  const dropped = (rows ?? []).filter((r) => r.status === "dropped");
  // 保留にした組は、この画面の一覧には出ない（STEP 1 の一覧に「保留」として残る）。押したあと消えたように見えないよう、数と行き先を知らせる
  const heldCount = (rows ?? []).filter((r) => r.status === "held").length;
  const shownIds = new Set(active.map((r) => r.id));
  // AIのレビューのあとで文が直された組（STEP 1 の「直す」など）。AIの指摘・点数・案は直す前の文へのものなので、一覧でそう分かるように出す
  const edited = await editedAfterReview(supabase, active, (diags ?? []).filter((d) => shownIds.has(d.row_id) && (Number(d.vague_score) >= 1 || !d.suggestion_value)));
  const dlist = (diags ?? []).filter((d) => shownIds.has(d.row_id)).map((d) => ({ ...d, issues: (d.issues ?? []) as string[], edited: edited.has(d.row_id) }));
  // 「最終レビュー」は、AIが実際にレビューした記録だけで数える。AIのレビュー前に御社が決めた組にも記録の行ができ、決めた時刻が入るが、
  // それはAIのレビューではない（御社が決めただけの行は、決定済み・点数0・指摘なし・案なし・前の案なし）
  const byAi = (d: (typeof dlist)[number]) => d.resolved == null || Number(d.vague_score) > 0 || d.issues.length > 0 || !!d.suggestion_value || (Array.isArray(d.redraft_history) && d.redraft_history.length > 0);
  const lastChecked = dlist.filter(byAi).map((d) => d.checked_at).sort().at(-1);
  const reviewLabel = lastChecked ? "AIにもう一度レビューしてもらう" : "入力した組をAIにレビューしてもらう";
  // 点数は0でも、前に出たAIの案が残っている未決の組（決めたあと「もう一度見直す」で戻した組）は、下の一覧に出るので、未対応に数える
  const open = dlist.filter((d) => d.resolved == null && (d.vague_score >= 1 || !!d.suggestion_value)).length;
  // レビューか御社の決定を一度行い、未対応の組が残っていなければ「まとめて絞る」は一通り終わり
  const reviewedAll = active.filter((r) => r.value_raw).every((r) => dlist.some((d) => d.row_id === r.id));
  const done = dlist.length > 0 && open === 0 && reviewedAll;
  // 「AIにレビューしてもらう」で実際にAIへ送られる組の数（サーバ側 runVagueCheck と同じ数え方：決めた組・AIが問題なしとした組は送らない）
  const dById = new Map(dlist.map((d) => [d.row_id, d]));
  const reviewable = active.filter((r) => {
    const d = dById.get(r.id);
    if (!r.value_raw || ["accepted", "kept", "held", "dropped"].includes(String(d?.resolved ?? ""))) return false;
    return !(d && d.resolved == null && Number(d.vague_score) === 0 && !d.suggestion_value && !d.edited);
  }).length;
  // AIのレビューで点数0・案なしになったあとで、STEP 1 などで文が直された組（AIはいまの文を見ていない。上のボタンでもう一度送られる）
  const editedOk = dlist.filter((d) => d.resolved == null && Number(d.vague_score) === 0 && !d.suggestion_value && d.edited).length;
  // AIがまだ一度もレビューしていない組（レビューは1回に30組まで。レビューのあとに STEP 1 で足した組も入る）。どの会社でも言える語にも当たらず数字・固有名詞もある組は、レビュー前は下の一覧に出ないので、数を知らせる
  const unreviewed = active.filter((r) => r.value_raw && !dById.has(r.id)).length;

  return (
    <div>
      <h1 className="serif text-[28px] leading-tight">まとめて絞る</h1>
      <StepGuide stageKey="merge" />
      <div className="mt-3"><ExportButton stageKey="merge" /></div>

      <div className="mt-12 space-y-14 max-w-[920px]">
        <BiasReport rows={active} setAside={(rows ?? []).filter((r) => r.status !== "active")} />

        <section>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="serif text-[20px]">ふわっと診断</h2>
              <p className="text-sm text-ink-2 mt-1 max-w-[40em]">入力した提供価値・体験価値を、選ばれる理由AIが1組ずつレビューします。「どの会社でも言える言葉になっていないか」「数字や固有名詞があるか」「体験価値が機能の言い換えになっていないか」を見て、ふわっとしている組には言い直し案を出します。直すかどうかは御社が決めます。どの会社でも言える語には、レビュー前から黄色の印がつきます。数字・固有名詞が見当たらない組も、レビュー前から下の一覧に出ます。</p>
            </div>
            <form action={runVagueCheck} data-busy-timeout="300000" data-busy-label="AIがレビューしています。数分かかることがあります。このままお待ちください…">
              <button className="btn-primary" type="submit" disabled={reviewable === 0}>{reviewLabel}</button>
            </form>
          </div>
          {active.length > 0 && reviewable === 0 && <p className="text-[12px] text-ink-2 mt-2 max-w-[40em]">AIにレビューを頼める組は、いまありません（御社が決めた組と、AIが「このままで通用する」と判断した組は、もう一度レビューしません）。<span data-admin-only>AIの言い直し案が出ていた組は、下の「決めた組」で「もう一度見直す」を押すと、もう一度頼めます。</span></p>}
          <AiNotice message={aiErr} />
          {reviewed && <p role="status" className="mt-3 rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em]">{reviewed}</p>}
          {lastChecked && <p className="text-[12px] text-ink-3 mt-2 num">最終レビュー {fmtMeeting(lastChecked)}　未対応 {open} 組</p>}
          {dlist.length > 0 && unreviewed > 0 && <p className="mt-3 rounded-[var(--radius)] bg-warm-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em]">AIがまだレビューしていない組が、{lastChecked ? "あと " : ""}<span className="num font-semibold">{unreviewed}</span> 組あります{lastChecked ? "（レビューは1回に30組までです。レビューのあとに STEP 1 で足した組も含みます）" : ""}。上の「{reviewLabel}」を押すと、{lastChecked ? "残りの組をレビューします" : "AIがレビューします（1回に30組まで）"}。すべての組のレビューが済み、まだ決めていない組をすべて決めると、次に進む案内が出ます。</p>}
          {editedOk > 0 && <p className="mt-3 rounded-[var(--radius)] bg-warm-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em]">AIのレビューのあとで文が変わり、AIがいまの文をまだ見ていない組が <span className="num font-semibold">{editedOk}</span> 組あります。<span data-edit>上の「{reviewLabel}」を押すと、いまの文をAIがレビューします。</span></p>}
          <VagueList rows={active} diags={dlist} dropped={dropped} redraftError={redraftErr} unreviewed={unreviewed} />
          {heldCount > 0 && <p className="mt-6 rounded-[var(--radius)] bg-paper-2 px-4 py-3 text-[13px] text-ink-2 leading-relaxed max-w-[40em]">保留にした組が <span className="num font-semibold text-ink">{heldCount}</span> 組あります。この画面には出ませんが、消えてはいません。<Link href="/sheet/diverge" className="text-navy underline underline-offset-4">STEP 1 の一覧</Link>に「保留」として残っています。<span data-admin-only>使うことにしたら、STEP 1 でその組の「戻す」を押してください（確認セッションで封をした時点で保留だった組は、戻せません）。</span><span data-member-only>使う組に戻す操作は、御社の担当者（主担当）が行います。</span></p>}
        </section>

        <section>
          <h2 className="serif text-[20px]">統合して最終案を決める</h2>
          <p className="text-sm text-ink-2 mt-1">診断を一通り見終えたら、ここで似た組をまとめます。この機能は準備中です。まとめ方はベレネッツとの面談で一緒に決めます。</p>
        </section>
      </div>

      {/* ベレネッツがすでに次の段階を開いているときは、面談を待つ案内を出さない（下の「次へ」と食い違うため） */}
      {meeting && done && !gate.ready && <MeetingNextBlock m={meeting} done before="まとめて絞る" />}
      <NextStepBar gate={gate} meeting={done || meeting?.held ? meeting : null} />
    </div>
  );
}
