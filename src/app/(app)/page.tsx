import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCustomer, isMember } from "@/lib/session";
import { STAGES, NOT_READY } from "@/lib/stages";
import { ProgramStart } from "@/components/ProgramStart";
import { isKickoffPassed, fmtMeeting } from "@/lib/meetings";
import { loadKickoff } from "@/server/kickoff";
import { isStep0Ready, loadNowStep, isMergeDone, countWaitingItems } from "@/server/gates";
import { loadPendingCandidates, loadMeetingNote, loadMeetingAfter } from "@/server/meetingNext";
import { KickoffPicker } from "@/components/KickoffPicker";
import { chooseMeeting, requestOtherDates } from "@/app/(app)/meetings/actions";
import { chooseKickoff } from "@/app/(app)/diagnosis/actions";
import { ClearQuery } from "@/components/ClearQuery";
import { PROFILE_ITEMS, itemNow } from "@/lib/profileItems";

const HOME_QUERY_KEYS = ["meeting", "kind"];

function greeting() {
  // 日本語の書式だと「14時」と返り、数にできない（いつも「こんばんは」になる）ので、数字だけの書式で時を取る
  const h = Number(new Intl.DateTimeFormat("en-US", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Tokyo" }).format(new Date()));
  if (h >= 5 && h < 10) return "おはようございます";
  if (h >= 10 && h < 17) return "こんにちは";
  return "こんばんは";
}

export default async function Home({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const { company, supabase, profile } = await requireCustomer();
  if (company.status === "diagnosed") {
    // 申込前：診断結果が最初の画面。申込後：ここで「契約→入金→キックオフ日」の進み具合を見せ、診断結果は振り返り用のリンクに
    if (!company.applied_at && !company.contracted_at && !company.paid_at) redirect("/diagnosis");
    const [{ data: d }, kickoff, { data: heldKickoff }] = await Promise.all([
      supabase.from("diagnosis_results").select("expires_at").eq("company_id", company.id).maybeSingle(),
      loadKickoff(company.id),
      supabase.from("company_meetings").select("held_at").eq("company_id", company.id).eq("kind", "kickoff").not("held_at", "is", null).order("held_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const paid = !!company.paid_at;
    const contracted = paid || !!company.contracted_at;
    // キックオフ（3時間）の終わりの時刻を過ぎたか。実施済みの記録がまだでも「当日まで」と出し続けない
    const kickoffAt = kickoff.chosen ?? kickoff.passed ?? null;
    const kickoffPassed = !!kickoffAt && isKickoffPassed(kickoffAt);
    const kickoffDone = paid && !!heldKickoff?.held_at;
    const now = kickoffDone ? "キックオフが終わりました。ベレネッツが STEP 1 を開くまで、少しお待ちください。" : !contracted ? "ベレネッツから申込書・契約書と請求書がメールで届きます（2営業日以内）。" : !paid ? "入金が確認されると、この画面でキックオフの日を選べるようになります。" : kickoff.failed ? "キックオフの日程を読み込めませんでした。" : !kickoffAt ? (kickoff.candidates.length === 0 ? "キックオフの候補日が届くまで、少しお待ちください。" : isMember(profile) ? "キックオフの日は、主担当の方が選びます。" : "キックオフの日を選んでください。") : kickoffPassed ? "キックオフの予定の日時を過ぎました。" : "キックオフの日が決まりました。当日まで、会社案内や資料を手元にそろえておいてください。";
    // 別日を希望すると候補が消えるだけになるので、希望が届いたことを出す（プログラム開始後のホームと同じ）。日を選んだときは、下の案内に決まった日が出るので重ねない
    const kickoffNote = sp?.meeting === "declined" && sp?.kind === "kickoff" ? await loadMeetingNote(supabase, company.id, "declined", "kickoff", kickoff) : null;
    return (
      <div>
        <ClearQuery keys={HOME_QUERY_KEYS} />
        <h1 className="serif text-[30px] leading-tight">{company.name}様、<span className="inline-block">{greeting()}。</span></h1>
        {kickoffNote && <p role="status" className="mt-6 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-4 py-3 text-sm max-w-[44em]">{kickoffNote}</p>}
        <p className="text-ink-2 mt-3 max-w-[40em] leading-relaxed">お申し込みありがとうございます。8週間は、キックオフから始まります。</p>
        <Link href="/diagnosis" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border-2 border-navy bg-navy-soft px-5 py-4 hover:brightness-[0.98]">
          <span>
            <span className="block text-[11px] font-semibold tracking-wide text-navy">初回ヒアリングの診断結果</span>
            <span className="serif block text-[18px] leading-snug mt-0.5">適合診断の結果を振り返る</span>
            <span className="block text-[12px] text-ink-2 mt-0.5">見つかった選ばれる理由の候補・顧客のブレーキ・8週間で残るもの。いつでも読み返せます</span>
          </span>
          <span className="text-navy text-[20px]" aria-hidden>→</span>
        </Link>
        <section className="mt-10">
          <p className="text-[13px] text-ink-3">いま</p>
          <h2 className="serif text-[22px] mt-1">{now}</h2>
        </section>
        <ProgramStart company={company} chosenDate={kickoffAt} dates={kickoff.candidates} expiresAt={d?.expires_at ?? null} heading={false} actionFirst kickoffDone={kickoffDone} kickoffFailed={kickoff.failed} />
      </div>
    );
  }
  // キックオフ前（onboarding）でまだ日を選んでいないときは、ホームで候補から選べるようにする（diagnosed のときと同じ選び方）
  const kickoffPick = company.status === "onboarding" && company.paid_at ? await loadKickoff(company.id) : null;
  const [{ data: progress, error: progressErr }, { data: hw, count: hwCount }, pick] = await Promise.all([
    supabase.from("v_divergence_progress").select("pair_count").eq("company_id", company.id).maybeSingle(),
    supabase.from("homeworks").select("id, title, why, due_at, priority", { count: "exact" }).eq("company_id", company.id).eq("status", "open").order("priority", { ascending: false }).order("due_at").limit(3),
    ["grace", "locked", "cancelled"].includes(company.status) ? Promise.resolve(null) : loadPendingCandidates(supabase, company.id),
  ]);
  const openHomework = hw?.length ?? 0;
  const rows = progressErr ? null : progress?.pair_count ?? 0; // 読めなかったときは null（「0組」とは分ける）
  // 編集期間が終わった会社は STEP 0 が空でも資料の登録を促さない（左メニューと同じ）
  const step0Ready = ["locked", "cancelled"].includes(company.status) ? true : await isStep0Ready(supabase, company.id);
  const step = step0Ready
    ? await loadNowStep(supabase, company.id, company.status, rows)
    : { key: "step0", title: "会社資料を上げる", body: "まず、会社案内やWebサイトを登録するか、御社の説明を入れてください。AIはここを土台に下書きを作るので、空のままでは次の段階（提供価値の書き出し）が開きません。" };
  // STEP 0 の画面は長い（スマホでは資料の登録欄だけで3画面分ある）ので、ボタンは、案内した欄のある場所を直接開く
  let at = "";
  // 資料は無いが下書きはある（適合診断の記録から作ったとき）：足りないのは資料ではなく承認なので、そちらを案内する
  const waitingItems = !step0Ready && company.status !== "grace" ? await countWaitingItems(supabase, company.id) : { a: 0, b: 0 };
  if (waitingItems.a > 0 || waitingItems.b > 0) {
    const what = waitingItems.a > 0 ? `STEP 0 の「御社の説明」に、確認待ちの下書きが${waitingItems.a}項目あります。` : `STEP 0 の「御社にお聞きしたいこと」に、メンバーの回答が${waitingItems.b}問、承認待ちです。`;
    const how = isMember(profile) ? "承認は主担当の方が行います。1項目以上承認されると、次の段階へ進む準備が整います。"
      : waitingItems.a > 0 ? "項目ごとに読んで、合っていれば「承認」、違うところは「直す」を選んでください。1項目以上承認するか直すと、次の段階へ進む準備が整います。"
      : "読んで、よければ「この回答にする」を選んでください。1問以上選ぶと、次の段階へ進む準備が整います。";
    step.title = waitingItems.a > 0 ? "御社の説明を確かめる" : isMember(profile) ? "御社への問いに答える" : "メンバーの回答を確かめる";
    at = waitingItems.a > 0 ? "#profile" : "#questions";
    step.body = `${what}${how}会社案内やWebサイトも登録すると、AIの下書きの材料が増えます。`;
  }
  // STEP 2・STEP 6 を終えて面談（確認セッション①・②）を待つ会社に、済んだ作業を「いま進めること」として出し続けない。
  // 日程が決まっている・候補日が届いている・予定の日時を過ぎた・実施済みのときは、そのとおりに出す（左メニューの日付、各 STEP の出口の案内と食い違わないように）
  const waitingFor = !step0Ready ? null
    : company.status === "week1_2" && step.key === "merge" && (await isMergeDone(supabase, company.id))
      ? { stage: "merge", lead: "「まとめて絞る」は、一通り終わりました。", next: "次は、確認セッション①（ベレネッツとの面談）で、絞った言葉を一緒に確認します。", opens: "STEP 3", tail: "面談のあと、ベレネッツが次のステップ（STEP 3）を開きます。それまでの間も、STEP 1・2 に戻って足したり磨き直したりして構いません。" }
      : company.status === "week3_5" && "done" in step && step.done
        ? { stage: "litmus", lead: "すべての組を見極めました。", next: "確認セッション②で、ベレネッツと一緒に残す言葉の順位を決めます。", opens: "STEP 7", tail: "" }
        : null;
  if (waitingFor) {
    const { lead, next, opens, tail } = waitingFor;
    const m = await loadMeetingAfter(supabase, company.id, waitingFor.stage);
    if (m?.held) step.body = `${lead}${m.label}も終わっています。ベレネッツが次のステップ（${opens}）を開くまで、少しお待ちください。`;
    else if (m?.passed) step.body = `${lead}${m.label}の予定の日時を過ぎました。面談が終わっているときは、ベレネッツが次のステップ（${opens}）を開くまで、少しお待ちください。面談がまだのときは、ベレネッツから日程をご連絡します。`;
    else {
      const date = !m || m.failed ? "" : m.at ? `日程は ${fmtMeeting(m.at)} です。`
        : m.candidates.length > 1 ? `候補日が届いています。${isMember(profile) ? "日程は、御社の担当者（主担当）が選びます。" : pick?.kind === m.kind ? "上の欄から1つ選んでください。" : ""}` // 上の欄は、先の面談（中間チェックなど）の候補日のこともある
        : "日程はベレネッツからご連絡します。";
      step.body = lead + next + date + tail;
    }
  }
  // キックオフ前（onboarding）は、STEP 0 の進み具合で案内を変える（資料を上げ終えた会社に、済んだことを次の一歩として出し続けない）
  if (step0Ready && company.status === "onboarding") {
    const { data: pi, error: piErr } = await supabase.from("profile_items").select("key, draft, value, status, source").eq("company_id", company.id);
    if (!piErr) {
      // a〜 はAIが下書きする項目（直す／承認／保留）、b〜 は御社が答える問い（承認は無く、答えると fixed になる）
      const a = (pi ?? []).filter((i) => i.key.startsWith("a"));
      const waiting = a.filter((i) => i.status === "draft").length;
      // メンバーの回答は、担当者が「この回答にする」を押すまで draft（御社が書いた文）のまま。未回答とは分けて数える
      const bDefs = PROFILE_ITEMS.filter((d) => d.group === "B");
      const bState = (k: string) => { const it = (pi ?? []).find((i) => i.key === k); return it?.status === "fixed" ? "done" : it?.status === "draft" && it.source === "御社が書いた文" ? "waiting" : "left"; };
      const bLeft = bDefs.filter((d) => bState(d.key) === "left").length;
      const bWaiting = bDefs.filter((d) => bState(d.key) === "waiting").length;
      // 承認・回答済みの項目に、メンバーが出した修正案（STEP 0 の画面に「担当者の承認待ち」と出ているもの）
      const fixDefs = PROFILE_ITEMS.filter((d) => !d.fixed && itemNow(d, (pi ?? []).find((i) => i.key === d.key)).pending);
      const fixes = fixDefs.length;
      const onlyB = fixDefs.every((d) => d.group === "B"); // 修正案が「御社にお聞きしたいこと」の答えにだけある
      const seen = (pi ?? []).some((i) => ["approved", "fixed", "held"].includes(i.status));
      // AIが一度でも下書きを作ったか（STEP 0 の画面と同じ見方：空の行があるか、御社が書いた文でない行があるか）
      const drafted = (pi ?? []).some((i) => i.status === "empty" || i.source !== "御社が書いた文");
      if (!drafted) {
        // まだAIの下書きが無い。資料があれば「下書きを作る」を案内し、無ければ従来の「会社資料を上げる」のまま
        const { count: docCount } = await supabase.from("company_documents").select("id", { count: "exact", head: true }).eq("company_id", company.id);
        if ((docCount ?? 0) > 0) {
          step.title = "御社の説明の下書きを作る"; at = "#profile";
          step.body = "資料の登録ができました。次は、STEP 0 の「御社の説明」にある「資料から下書きを作る」を押してください。AIが資料を読んで下書きを作るので、それを直すところから始まります。";
        }
      } else if (waiting > 0) {
        step.title = "御社の説明を確かめる"; at = "#profile";
        step.body = `STEP 0 の「御社の説明」に、確認待ちの下書きが${waiting}項目あります。項目ごとに読んで、${isMember(profile) ? "違うところは「直す」から修正案を出せます（承認は主担当の方が行います）。" : "合っていれば「承認」、違うところは「直す」を選んでください。"}`;
      } else if (fixes > 0 && !isMember(profile)) {
        step.title = "メンバーの修正案を確かめる"; at = onlyB ? "#questions" : "#profile";
        step.body = `STEP 0 の「${onlyB ? "御社にお聞きしたいこと" : "御社の説明"}」に、メンバーの修正案・回答が${fixes + bWaiting}項目、承認待ちです。使うときは「この案に直す」（問いへの答えは「この回答にする」）、いまの文を残すときは「見送る」を選んでください。`;
      } else if (seen && bLeft > 0) {
        step.title = "御社への問いに答える"; at = "#questions";
        step.body = `STEP 0 の「御社にお聞きしたいこと」に、まだ答えていない問いが${bLeft}問あります。分かる範囲で、御社の言葉で答えてください。キックオフ面談のあと、ベレネッツが次のステップ（STEP 1）を開きます。`;
      } else if (seen && bWaiting > 0 && !isMember(profile)) {
        step.title = "メンバーの回答を確かめる"; at = "#questions";
        step.body = `STEP 0 の「御社にお聞きしたいこと」に、メンバーの回答が${bWaiting}問、承認待ちです。読んで、よければ「この回答にする」を選んでください。`;
      } else if (seen) {
        step.title = "御社の説明を見直す";
        // メンバーには、自分たちの修正案・回答が承認待ちで残っていることを伝える（「確認待ちはありません」と出さない）
        const mine = fixes + bWaiting;
        step.body = (mine > 0 ? `メンバーの修正案・回答が${mine}項目、担当者（主担当）の承認待ちです。` : "御社の説明に、確認待ちの下書きはありません。") + "キックオフ面談のあと、ベレネッツが次のステップ（STEP 1）を開きます。それまでは、資料の追加や説明の見直しができます。";
      }
      // ほかの案内を先に出すときも、修正案が待っていることは添える
      if (fixes + bWaiting > 0 && !isMember(profile) && (!drafted || waiting > 0)) step.body += `ほかに、メンバーの修正案・回答が${fixes + bWaiting}項目、承認待ちです。`;
    }
  }
  const stage = STAGES.find((s) => s.key === step.key);
  const closed = ["grace", "locked", "cancelled"].includes(company.status); // 編集できない会社（猶予期間も閲覧のみ）。答えられない宿題や、ステップの進め方は案内しない
  // このホームで面談の日を選んだ・別日を希望した直後のお知らせ。文はURLから受け取らず、記号と実際の予定・記録から作る
  const meetingNote = (sp?.meeting === "chosen" || sp?.meeting === "declined") && typeof sp?.kind === "string"
    ? await loadMeetingNote(supabase, company.id, sp.meeting, sp.kind, kickoffPick)
    : null;

  return (
    <div>
      <ClearQuery keys={HOME_QUERY_KEYS} />
      <h1 className="serif text-[30px] leading-tight">{company.name}様、<span className="inline-block">{greeting()}。</span></h1>
      {meetingNote && <p role="status" className="mt-6 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-4 py-3 text-sm max-w-[44em]">{meetingNote}</p>}

      {/* 読めなかっただけのときに、候補が届いていないように見せない */}
      {kickoffPick?.failed && <p role="alert" className="mt-8 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm max-w-[44em]">キックオフの日程を読み込めませんでした。少し待って、画面を読み込み直してください。</p>}
      {kickoffPick && !kickoffPick.chosen && kickoffPick.candidates.length > 0 && (
        <section id="kickoff-pick" className="scroll-mt-20 md:scroll-mt-6 mt-8 rounded-[var(--radius)] border-2 border-warm bg-warm-soft px-6 py-5 max-w-[44em]">
          <p className="text-[11px] font-semibold tracking-wide text-warm">ベレネッツとの面談 · キックオフ</p>
          <p className="text-[15px] mt-1">キックオフ（3時間・オンライン）の候補日が <span className="num font-semibold">{kickoffPick.candidates.length}</span> 件届いています。<span data-admin-only>ご都合のよい日時を1つ選んでください。</span></p>
          <KickoffPicker dates={kickoffPick.candidates} action={chooseKickoff} kind="kickoff" declineAction={requestOtherDates} from="home" />
        </section>
      )}

      {pick && (
        <section id="meeting-pick" className="scroll-mt-20 md:scroll-mt-6 mt-8 rounded-[var(--radius)] border-2 border-warm bg-warm-soft px-6 py-5 max-w-[44em]">
          <p className="text-[11px] font-semibold tracking-wide text-warm">ベレネッツとの面談 · {pick.label}</p>
          <p className="text-[15px] mt-1">候補日が <span className="num font-semibold">{pick.candidates.length}</span> 件届いています。<span data-admin-only>ご都合のよい日時を1つ選んでください。</span></p>
          <KickoffPicker dates={pick.candidates} action={chooseMeeting} label={pick.label} kind={pick.kind} declineAction={requestOtherDates} from="home" />
        </section>
      )}

      <section className="mt-12">
        <p className="text-[13px] text-ink-3">いま進めること</p>
        <h2 className="serif text-[22px] mt-1">{step.title}</h2>
        <p className="text-ink-2 mt-2 max-w-[40em] leading-relaxed">{step.body}</p>
        {stage && !NOT_READY.has(stage.key) && (
          <Link href={`${stage.href}${at}`} className="btn-primary inline-block mt-6">
            {step.title} →
          </Link>
        )}
        {stage && NOT_READY.has(stage.key) && (
          <p className="mt-6 rounded-[var(--radius)] bg-paper-2 px-5 py-4 text-sm text-ink-2 max-w-[40em]">この段階の画面は、いま準備中です。できあがりしだい、この画面でご案内します。それまでは前の段階の見直しや、宿題を進めてください。</p>
        )}
        {company.reaccess && company.reaccess_until && (
          <p className="mt-4 rounded-[var(--radius)] bg-navy-soft px-5 py-3 text-sm text-ink-2 max-w-[40em]">
            ご連絡をいただき、ベレネッツが <span className="num font-semibold text-ink">{new Date(company.reaccess_until).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric" })}</span> まで、提供価値シートを閲覧・ダウンロードできるようにしています（編集はできません）。
          </p>
        )}
        {company.status === "locked" && <a href="/api/export?step=deploy" className="btn-primary inline-block mt-6">提供価値シートをダウンロード</a>}
        {!closed && <p className="text-[13px] text-ink-3 mt-6 max-w-[40em] leading-relaxed">
          ステップは STEP 0 から順に進みます。各画面のいちばん下に「次のステップ」があり、条件を満たすとボタンが押せます。画面が準備中の段階は、できあがりしだいご案内します。ベレネッツとの面談のあとに開くステップもあります。
        </p>}
      </section>

      {openHomework > 0 && !closed && (
        <section className="mt-12 rounded-[var(--radius)] bg-navy-soft px-6 py-5 max-w-[40em]">
          <p className="text-[11px] font-semibold tracking-wide text-navy">宿題 · 次の面談までに</p>
          <p className="text-sm text-ink-2 mt-1">シートの「仮説」を事実に変えるために、御社に調べてもらうことです。一人で決めず、周りの人に聞いてから書いてください。</p>
          <ul className="mt-3 space-y-2">
            {hw!.map((h) => (
              <li key={h.id} className="text-sm">
                <span className="text-hypo text-xs mr-2">{"★".repeat(h.priority)}</span>
                <span>{h.title}</span>
                {h.due_at && <span className="num text-[12px] text-ink-3 ml-2">期限 {new Date(h.due_at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" })}</span>}
                {h.why && <span className="block text-[12px] text-ink-3 ml-7">効く場所：{h.why}</span>}
              </li>
            ))}
          </ul>
          {(hwCount ?? 0) > openHomework && <p className="text-[13px] text-ink-2 mt-3">ほかに <span className="num font-semibold text-ink">{hwCount! - openHomework}</span> 件あります。「宿題を見る」で、すべて確かめられます。</p>}
          <Link href="/homework" className="btn-primary inline-block mt-4">宿題を見る</Link>
        </section>
      )}
    </div>
  );
}
