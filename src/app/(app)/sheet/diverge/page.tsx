import { ClosedStage } from "@/components/ClosedStage";
import { Step0Required } from "@/components/Step0Required";
import { isStep0Ready } from "@/server/gates";
import { STAGES, isStageOpen } from "@/lib/stages";
import { ExportButton } from "@/components/ExportButton";
import { NextStepBar } from "@/components/NextStepBar";
import { stepGate } from "@/lib/gates";
import { loadGateCtx } from "@/server/gates";
import { requireCustomer } from "@/lib/session";
import { FACETS, facetForToday, loadFacetPrompt } from "@/server/sheet";
import { loadFixedText } from "@/server/ai/client";
import { addRow, requestDraft, requestExperienceDrafts } from "./actions";
import { KeepForm } from "@/components/KeepForm";
import { GrowText } from "@/components/GrowText";
import { RowList } from "@/components/RowList";
import { FacetBars } from "@/components/FacetBars";
import { FacetLink } from "@/components/FacetLink";
import { PinFacet } from "@/components/PinFacet";
import { StepGuide } from "@/components/StepGuide";
import { loadSeals } from "@/server/seals";
import { sealOn, SEAL_LABEL } from "@/lib/seals";
import { lastAiError, lastRowNotice } from "@/server/aiGuard";
import { AiNotice } from "@/components/AiNotice";
import { LoadFailedNote } from "@/components/LoadFailed";

export const maxDuration = 300; // AIの下書きが画面側の待ち時間より先に打ち切られないように

export default async function DivergePage({ searchParams }: PageProps<"/sheet/diverge">) {
  const sp = await searchParams;
  const { supabase, company, user } = await requireCustomer();
  if (!isStageOpen(STAGES.find((x) => x.key === "diverge")!, company.status)) return <ClosedStage stageKey="diverge" status={company.status} />;
  if (!(await isStep0Ready(supabase, company.id))) return <Step0Required stageKey="diverge" />;
  const [{ data: rows, error: rowsErr }, seals, { data: progress, error: progressErr }, fixed] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq, value_raw, experience_value_v1, experience_value, target, one_liner, target_tag, facet, round, status, created_by, confirmed_at, created_at").eq("company_id", company.id).order("seq"),
    loadSeals(supabase, company.id),
    supabase.from("v_divergence_progress").select("*").eq("company_id", company.id).maybeSingle(),
    loadFixedText("round1_intro"),
  ]);
  // 読み込めなかったときは、「0組」「まだ1組もありません」と出さない（書いた組が消えたように見えるため）。入力欄は残す
  const loadFailed = !!rowsErr || !!progressErr;
  if (loadFailed) console.error("sheet/diverge load", rowsErr?.code, progressErr?.code);
  const byFacet = (progress?.by_facet ?? {}) as Record<string, number>;
  const count = progress?.pair_count ?? 0;      // 対になっている組数
  const total = progress?.row_count ?? 0;       // 行数（体験価値が空も含む）
  // AIの下書きを付けられるのは、使っている（保留・却下でない）行だけ。ボタンはその数で出す
  const missingActive = (rows ?? []).filter((r) => r.status === "active" && r.value_raw && !r.experience_value_v1?.trim()).length;
  // 見出しの「確定 n組」は、組（提供価値・体験価値の両方がある行）だけを数える。体験価値が空のまま「確定」を押した行は、まだ組ではない
  const confirmed = (rows ?? []).filter((r) => r.confirmed_at && r.status === "active" && r.experience_value_v1?.trim()).length;
  // まだ見ていないAIの下書きは、承認・確定・直すまで「〇組」に数えない（SQL 0046）
  // 御社が書いた行にAIが体験価値だけを下書きした行（印つき）も、承認・確定するまで数えない（SQL 0050）ので、ここに含める
  const aiPending = (rows ?? []).filter((r) => (r.created_by === "ai" || r.target_tag === "仮説（体験価値はAI下書き）") && (r.status === "active" || r.status === "held") && r.experience_value_v1?.trim()).length;
  const rec = facetForToday(byFacet, progress?.max_round ?? 1);
  // 面は顧客が選べる（URLで保持）。指定が無ければ「いちばん薄い面」をおすすめとして出す
  const chosen = typeof sp?.facet === "string" ? FACETS.find((f) => f.key === sp.facet) : undefined;
  const facet = chosen ?? rec.facet;
  const round = rec.round;
  const tpl = await loadFacetPrompt(facet.key, round);
  const ctx = await loadGateCtx(supabase, company.id, company.status);
  const gate = stepGate("diverge", ctx);
  const aiErr = await lastAiError(supabase, company.id, "row.draft");
  // 押したあと何が起きたかを、ボタンのそばに出す（AIのエラーが出ているときは、AIの下書きのお知らせは出さない）
  const done = await lastRowNotice(supabase, company.id, user.id, { addOnly: !!aiErr });

  return (
    <div>
      {!chosen && !loadFailed && <PinFacet facet={facet.key} />}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 sm:gap-8">
        <div>
          <h1 className="serif text-[28px] leading-tight">提供価値・体験価値を出す</h1>
          <p className="text-ink-2 text-sm mt-2 max-w-[40em]">
            {loadFailed ? "いまの組の数を読み込めませんでした。少し待って、画面を読み込み直してください。" : count < 20 && ctx.mergeStarted ? `いま${count}組。「まとめて絞る」は、始めたあとなので開いたままです。組を足しながら進めて構いません。目標は30組。` : count < 20 && gate.ready ? `いま${count}組。ベレネッツが次の段階を開いています。組を足しながら進めて構いません。目標は30組。` : count < 20 ? `あと${20 - count}組で、まとめて絞る段階に進めます。目標は30組。` : count < 30 ? `${count}組。目標の30組まで出し切ると、絞ったあとに残る言葉が強くなります。` : `${count}組。出し切りました。まとめて絞る段階へ。`}
            {missingActive > 0 && <span className="text-warm">　体験価値が空の行が{missingActive}行。</span>}
            {confirmed > 0 && <span className="text-navy">　確定 {confirmed}組。</span>}
            {aiPending > 0 && <span className="text-ink-3">　ほかに、AIが下書きした組（体験価値だけAIが書いた行も含みます）が{aiPending}組あります（承認・確定するまで組の数には入りません。<span data-admin-only>保留の組は「戻す」から</span><span data-member-only>承認・確定と、保留の組を戻す操作は、御社の担当者（主担当）が行います</span>）。</span>}
          </p>
        </div>
        <div className="sm:text-right shrink-0">
          <div className="serif leading-none">
            <span className="text-[56px]">{loadFailed ? "—" : count}</span>
            <span className="text-[20px] text-ink-3"> / 30<span className="text-[13px] font-normal ml-1">組</span></span>
          </div>
          {!loadFailed && <FacetBars facets={FACETS.map((f) => ({ key: f.key, label: f.label, short: f.short, n: byFacet[f.key] ?? 0 }))} />}
        </div>
      </header>

      <StepGuide stageKey="diverge" />
      <div className="mt-3"><ExportButton stageKey="diverge" /></div>

      <section className="mt-10">
        <p className="text-xs text-ink-3">面（問いの角度）を選ぶ · {round}周目{loadFailed ? "" : facet.key === rec.facet.key ? "（まだ組が少ない面をおすすめしています）" : "（● は、まだ組が少ないおすすめの面です）"}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {FACETS.map((f) => (
            <FacetLink key={f.key} href={`/sheet/diverge?facet=${f.key}`} current={f.key === facet.key} className={`rounded-full border px-3 py-1 text-[13px] ${f.key === facet.key ? "bg-navy border-navy text-on-accent" : "border-hair text-ink-2 hover:text-ink"}`}>
              {f.label} {!loadFailed && <span className="num opacity-70">{byFacet[f.key] ?? 0}</span>}{!loadFailed && f.key === rec.facet.key && f.key !== facet.key ? <span className="ml-1 text-warm">●</span> : null}
            </FacetLink>
          ))}
        </div>
        <h2 className="serif text-[22px] mt-4">{facet.label}</h2>
        <p className="text-sm text-ink-2 mt-1 max-w-[40em]">{tpl?.prompt_template ?? facet.hint}</p>
        {tpl?.helper_examples && <p className="text-xs text-ink-3 mt-2 whitespace-pre-line">{tpl.helper_examples}</p>}

        {fixed && <p className="mt-6 text-sm text-ink-2 leading-relaxed border-l-2 hairline pl-4 max-w-[40em] whitespace-pre-line">{fixed}</p>}

        <KeepForm action={addRow} className="mt-6 max-w-[880px]" noticeClassName="mt-3 max-w-[40em]">
          <input type="hidden" name="facet" value={facet.key} />
          <input type="hidden" name="round" value={round} />
          <input type="hidden" name="pinned" value={chosen ? "1" : ""} />
          <div className="grid gap-x-6 gap-y-3 md:grid-cols-[1fr_1fr]">
            <label className="block">
              <span className="text-xs text-ink-2">御社は、</span>
              <GrowText name="value" required maxLength={500} placeholder="〜できる（提供価値）" className="block w-full border-b hairline py-2 text-base" />
            </label>
            <label className="block">
              <span className="text-xs text-ink-2">だから、お客様は、</span>
              <GrowText name="experience" maxLength={500} placeholder="〜と感じることができる（体験価値）" className="block w-full border-b hairline py-2 text-base" />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-3 items-end">
            <label className="w-full sm:w-48">
              <span className="text-xs text-ink-2">誰向け（任意）</span>
              <GrowText name="target" maxLength={200} className="block w-full border-b hairline py-2 text-sm" />
            </label>
            <button className="btn-primary" type="submit">1組足す</button>
            <span className="text-[12px] text-ink-3">体験価値は後から埋めてもかまいません（提供価値・体験価値はそれぞれ500字まで）</span>
          </div>
          {/* 面ごとの例が無い面では、はじめての方に「1組」の形が伝わるよう、書き方の例を1つ出す（どの面にも当てはまる形だけ。問いの中身ではない） */}
          {!tpl?.helper_examples?.trim() && (
            <p className="mt-3 text-[12px] text-ink-3 leading-relaxed max-w-[44em]">書き方の例：御社は「見積もりを、ご依頼の当日に出すことができる」。だから、お客様は「社内の検討を止めずに進められると感じることができる」。　小さなこと・当たり前に思えることで構いません。</p>
          )}
        </KeepForm>

        <AiNotice message={aiErr} />
        {done && (
          <p role="status" className="mt-3 rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em]">
            {done.text}{done.seq ? <a href={`#row-${done.seq}`} className="ml-2 underline underline-offset-4 whitespace-nowrap">その行を見る</a> : null}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          <form action={requestDraft} data-busy-timeout="300000" data-busy-label="AIが下書きを作っています。1分ほどかかることがあります。このままお待ちください…">
            <input type="hidden" name="facet" value={facet.key} />
            <input type="hidden" name="round" value={round} />
            <input type="hidden" name="pinned" value={chosen ? "1" : ""} />
            <button className="rounded-[var(--radius)] border-2 border-navy bg-paper text-navy px-4 py-2 text-[14px] font-semibold hover:bg-navy-soft transition-colors" type="submit">この面でAIに下書きを出させる（対で）</button>
          </form>
          {missingActive > 0 && (
            <form action={requestExperienceDrafts} data-busy-timeout="300000" data-busy-label="AIが下書きを作っています。1分ほどかかることがあります。このままお待ちください…">
              <button className="rounded-[var(--radius)] border-2 border-navy bg-paper text-navy px-4 py-2 text-[14px] font-semibold hover:bg-navy-soft transition-colors" type="submit">{missingActive > 10 ? `体験価値が空の${missingActive}行のうち、まず10行にAIの下書きを付ける` : `体験価値が空の${missingActive}行に、AIの下書きを付ける`}</button>
            </form>
          )}
        </div>
      </section>

      <section className="mt-12">
        {/* 一覧のボタンが何をするかを、はじめての方に1か所で伝える（「確定」を押さないと進めないのか、が分からないため）。閲覧だけのときは出さない（data-edit） */}
        {(rows ?? []).some((r) => r.status !== "merged") && (
          <p data-edit className="mb-3 text-[12px] text-ink-3 leading-relaxed max-w-[52em]">
            <span data-admin-only>各組のボタン：「直す」は文の書き直し。「確定」は「この文でよい」と決めた目印です（提供価値・体験価値の両方を御社が書いた組は、押さなくても20組・30組の数に入ります）。「承認」は、AIの下書きを御社の組として受け入れます（AIが書いた文は、御社が承認・確定するか、直して確定するまで数に入りません）。「保留」は、いったん脇に置きます（消えません。「戻す」で戻せます。数に入っていた組は、保留のあいだも20組・30組の数に入ったままです。AIの下書きは、戻すと承認した扱いになります。確認セッションで封をした組は、保留・戻すができません）。</span>
            <span data-member-only>各組の「直す」で、文を書き直せます。承認・確定・保留は、御社の担当者（主担当）が行います。</span>
          </p>
        )}
        {rowsErr && <LoadFailedNote />}
        {!rowsErr && <RowList rows={(rows ?? []).map((r) => { const s = sealOn(seals, "sheet_rows.value_raw", r.created_at) ?? (r.experience_value ? sealOn(seals, "sheet_rows.experience_value", r.created_at) : null); return { ...r, sealed: s ? SEAL_LABEL[s.session] : null, valueSealed: !!sealOn(seals, "sheet_rows.value_raw", r.created_at), statusSealed: !!sealOn(seals, "sheet_rows.status", r.created_at) }; })} facets={FACETS.map((f) => ({ key: f.key, label: f.label }))} />}
      </section>
      {!loadFailed && <NextStepBar gate={gate} />}
    </div>
  );
}
