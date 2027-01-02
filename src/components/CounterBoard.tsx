"use client";
import { valueBody, experienceBody, quoteBody } from "@/lib/subject";
import { useState } from "react";
import { useEdits } from "@/lib/useEdits";
import { saveCounterWithResult, redraftCounter, restoreCounter } from "@/app/(app)/sheet/counter/actions";
import { LostText, keepLostText, showDoneNotice, showResultNotice } from "@/components/ResultForm";
import { callAction } from "@/lib/callAction";
import { decodeCounter } from "@/lib/history";
import { SealReason, SealBadge } from "@/components/SealReason";
import { BRAKE_KINDS, EVIDENCE_TAG_LABEL } from "@/lib/brakes";
import { hasHole, HOLE_SPLIT } from "@/lib/counter";
import { becauseBody } from "@/lib/because";
import { GrowText } from "@/components/GrowText";
import { nl } from "@/lib/limits";

export type CounterRow = { id: string; seq: number; value_raw: string | null; experience: string | null };
export type CounterBrake = {
  id: string; row_id: string; kind: string; customer_words: string | null;
  counter_message: string | null; because: string | null; because_tag: string; counter_by: string | null; counter_approved_at: string | null; counter_history: string[];
  sealed?: string | null;
};

const tagCls: Record<string, string> = { fact: "tag-fact", verify: "tag-verify", hypothesis: "tag-hypo" };
const tagText: Record<string, string> = { fact: "text-fact", verify: "text-verify", hypothesis: "text-hypo" };
const OPT = "rounded-[var(--radius)] border px-3 py-1.5 text-[13px] font-medium transition-colors";

/** 穴（○・【要…】）を目立たせて表示する */
function WithHoles({ text }: { text: string }) {
  const parts = text.split(HOLE_SPLIT);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <mark key={i} className="bg-warm-soft text-warm font-semibold px-0.5 rounded-sm">{p}</mark> : <span key={i}>{p}</span>))}</>;
}

/** 前に出た答え（履歴）から選んで戻す */
function HistoryPick({ b, act }: { b: CounterBrake; /** 「この答えに戻す」を送る（保存できなかったときの知らせは呼び出し側が出す） */ act: (fd: FormData) => Promise<void> }) {
  if (b.counter_history.length === 0) return null;
  return (
                            <details className="mt-3 text-[12px]">
                              <summary className="cursor-pointer text-navy font-semibold">前に出た答えから選ぶ（{b.counter_history.length}）</summary>
                              <ul className="mt-2 space-y-2">
                                {/* 新しい順に並べる。戻すときは位置ではなく中身を送る */}
                                {b.counter_history.map((h, i) => ({ e: decodeCounter(h), i })).reverse().map(({ e, i }) => (
                                  <li key={i} className="rounded-[var(--radius)] border hairline bg-paper-2 px-3 py-2">
                                    <p className="text-[13px] text-ink leading-snug"><span className="text-[11px] text-ink-3 mr-1.5">⑤</span>{e.c}</p>
                                    {e.b && <p className="text-[12px] text-ink-2 leading-snug mt-0.5"><span className="text-[11px] text-ink-3 mr-1.5">⑥ なぜなら</span>{becauseBody(e.b)}</p>}
                                    <form action={act} className="mt-1.5">
                                      <input type="hidden" name="id" value={b.id} /><input type="hidden" name="entry" value={b.counter_history[i]} />
                                      <button className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} type="submit">この答えに戻す</button>
                                    </form>
                                  </li>
                                ))}
                              </ul>
                              <p className="text-[11px] text-ink-3 mt-1.5">戻すと、いまの答えはここ（前に出た答え）に移ります。最大5件まで残ります。</p>
                            </details>
  );
}

/** ブレーキの言葉と、いま保存されている答え */
type Now = { words: string; counter: string; because: string; tag: string };

/** 「直す」の欄。中身は state で持つ（保存できなかったとき、送信後のフォームの初期化で書いた文・選んだ印が消えないように。select は、失敗のたびに、選んだ値を初期値にして作り直す） */
function EditFields({ b, rev, now }: { b: CounterBrake; /** 保存に失敗するたびに変わる数 */ rev: number; /** 開いているあいだに変わっていた、いまの内容 */ now?: Now }) {
  const [c, setC] = useState(b.counter_message ?? "");
  const [w, setW] = useState(b.because ?? "");
  const [t, setT] = useState(b.because_tag);
  // 開いたときの内容。開いているあいだに変わっていないかを、サーバで確かめる
  const [base, setBase] = useState<Now>({ words: b.customer_words ?? "", counter: c, because: w, tag: t });
  const [seen, setSeen] = useState(rev);
  // 変わっていて保存されなかったとき：書き換えていない欄だけ、いまの内容に入れ替える（書いた文は残す）
  if (rev !== seen) {
    setSeen(rev);
    if (now) {
      if (nl(c) === nl(base.counter)) setC(now.counter);
      // 印は「なぜなら」の確かさ。「なぜなら」を入れ替えるときは一緒に入れ替え、書き換えていたら別の文の印を付けない
      if (nl(w) === nl(base.because)) { setW(now.because); if (t === base.tag) setT(now.tag); }
      setBase(now);
    }
  }
  return (
    <>
      <input type="hidden" name="base_words" value={base.words} /><input type="hidden" name="base_counter" value={base.counter} /><input type="hidden" name="base_because" value={base.because} /><input type="hidden" name="base_tag" value={base.tag} />
      <LostText rev={rev} text={`⑤ 先回りの答え：${c}${w.trim() ? `　⑥ なぜなら：${w}` : ""}`} />
      <label className="block"><span className="text-[11px] text-ink-3">⑤ 先回りの答え</span>
        <GrowText multiline name="counter" data-sealed data-seal-base={b.counter_message ?? ""} value={c} onChange={(e) => setC(e.target.value)} rows={3} maxLength={500} required className="w-full border-b hairline py-1 text-[14px] bg-transparent" placeholder="お客様の言葉に、御社の言葉で答える（数字・条件・固有名詞を入れる）" /></label>
      <label className="block"><span className="text-[11px] text-ink-3">⑥ なぜなら</span>
        <GrowText multiline name="because" data-sealed data-seal-base={b.because ?? ""} value={w} onChange={(e) => setW(e.target.value)} rows={2} maxLength={500} className="w-full border-b hairline py-1 text-[14px] bg-transparent" placeholder="その答えが本当だと言える根拠（手順・体制・数字・資格・保証・実績）" /></label>
      <p className="text-[11px] text-ink-3">それぞれ500字まで</p>
      <label className="block"><span className="block text-[11px] text-ink-3">根拠タグ（確かさ）</span>
        <select key={rev} name="tag" data-sealed={b.because_tag === "fact" ? "" : undefined} data-seal-base={b.because_tag ?? "hypothesis"} defaultValue={t} onChange={(e) => setT(e.target.value)} className="max-w-full border-b hairline py-1 text-[13px] bg-transparent">
        <option value="fact">事実（確認済み）</option><option value="verify">要確認（数字・条件を確かめたい）</option><option value="hypothesis">仮説（根拠なし）</option>
      </select></label>
    </>
  );
}

/** 組ごとに、ブレーキ1枚ずつ ⑤先回りの答え と ⑥なぜなら を並べる。直す／承認／AIに別案 */
export function CounterBoard({ rows, brakes }: { rows: CounterRow[]; brakes: CounterBrake[] }) {
  const edits = useEdits<Now>(); // 開いている「直す」の欄と、できなかった理由（答えごと。書きかけのまま別の答えを開いても消えない）
  edits.prune((id) => brakes.some((b) => b.id === id));
  // 「このままでよい」「承認を外す」：保存できなかったときだけ、その答えの下に知らせる（その答えが一覧から消えるときは画面の下に）
  const quick = (id: string) => async (fd: FormData) => {
    showResultNotice(null);
    const from = window.location.pathname;
    const res = await callAction(() => saveCounterWithResult(fd));
    const gone = "gone" in res && res.gone; // 答えの下には残さない（あとで一覧に戻したときに、前の理由が出たままになるため）
    edits.setErr(id, res.ok || !res.error || gone ? null : { text: res.error });
    if (gone && res.error && window.location.pathname === from) showResultNotice(res.error);
  };
  // 「この答えに戻す」：できなかったときはその答えの下に、できたとき・その答えが一覧から消えるときは画面の下に知らせる
  const restore = (id: string) => async (fd: FormData) => {
    showResultNotice(null);
    const from = window.location.pathname;
    const res = await callAction(() => restoreCounter(fd));
    const gone = "gone" in res && res.gone; // 答えの下には残さない（あとで一覧に戻したときに、前の理由が出たままになるため）
    edits.setErr(id, res.ok || !res.error || gone ? null : { text: res.error });
    if (window.location.pathname !== from) return; // 待つ間に別の画面へ移っていたら、前の画面の知らせは出さない
    if (gone && res.error) showResultNotice(res.error);
    else if ("done" in res && res.done) showDoneNotice(res.done);
  };
  // 「AIに別の答えを頼む」も同じ（答えが返らなかったときも、その答えの下に知らせる）
  const redraft = (id: string) => async (fd: FormData) => { showResultNotice(null); const from = window.location.pathname; const res = await callAction(() => redraftCounter(fd)); const gone = "gone" in res && res.gone; if (gone && res.error && window.location.pathname === from) showResultNotice(res.error); edits.setErr(id, res.ok || !res.error || gone ? null : { text: res.error }); };
  const byRow = new Map<string, CounterBrake[]>();
  for (const b of brakes) { const l = byRow.get(b.row_id) ?? []; l.push(b); byRow.set(b.row_id, l); }
  const shown = rows.filter((r) => byRow.has(r.id));
  if (shown.length === 0) return <p className="text-sm text-ink-3">外すブレーキがまだありません。STEP 3 でお客様のブレーキを書き出してください。</p>;
  return (
    <ol className="space-y-8">
      {shown.map((r) => {
        const list = byRow.get(r.id)!;
        // 穴の残っていない答えだけを数える（見出しの数字と同じ判定）
        const facts = list.filter((b) => b.counter_message?.trim() && !hasHole(b.counter_message) && !hasHole(b.because) && b.because_tag === "fact").length;
        return (
          <li key={r.id} className="rounded-[var(--radius)] border hairline overflow-hidden">
            <div className="bg-paper-2 px-5 py-3 flex items-start gap-3">
              <span className="num text-xs text-ink-3 w-6 pt-1">{r.seq}</span>
              <div className="flex-1 min-w-0">
                <p className="serif text-[16px] leading-snug"><span className="text-[11px] text-ink-3 font-normal mr-1.5">御社は</span>{valueBody(r.value_raw)}</p>
                {r.experience && <p className="text-[13px] text-ink-2 mt-0.5"><span className="text-[11px] text-ink-3 mr-1.5">だから、お客様は</span>{experienceBody(r.experience)}</p>}
              </div>
              {facts === 0
                ? <span className="text-[11px] font-semibold text-warm border border-warm rounded-full px-2 py-0.5 whitespace-nowrap" title="この組には、根拠が「事実」の答えがまだありません">事実 0件</span>
                : <span className="text-[11px] text-fact whitespace-nowrap pt-1">事実 {facts}件</span>}
            </div>
            <ul className="divide-y divide-hair">
              {list.map((b) => {
                const k = BRAKE_KINDS.find((x) => x.key === b.kind);
                const open = edits.isOpen(b.id);
                const hole = hasHole(b.counter_message) || hasHole(b.because);
                const done = !!b.counter_message?.trim() && !hole;
                return (
                  <li key={b.id} className="px-5 py-4 grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                    <div>
                      <p className="text-[11px] font-semibold tracking-[0.08em] text-ink-3">{k?.label ?? b.kind}<span className="font-normal ml-1.5">{k?.one}</span></p>
                      <p className="text-[14px] leading-snug mt-1">「{quoteBody(b.customer_words)}」</p>
                    </div>
                    <div className={`pl-3 tag-line ${b.counter_message ? tagCls[b.because_tag] ?? "tag-hypo" : "tag-none"}`}>
                      {open ? (
                        <form action={async (fd) => { showResultNotice(null); const res = await callAction(() => saveCounterWithResult(fd)); if (res.ok) edits.close(b.id); else if ("gone" in res && res.gone) { edits.close(b.id); showResultNotice(res.error ?? null); keepLostText(`⑤ 先回りの答え：${String(fd.get("counter") ?? "")}${String(fd.get("because") ?? "").trim() ? `　⑥ なぜなら：${String(fd.get("because"))}` : ""}`); } else edits.setErr(b.id, { text: res.error ?? "保存できませんでした。", now: "now" in res ? res.now : undefined }); }} className="space-y-2">
                          <input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="fix" />
                          <EditFields b={b} rev={edits.err(b.id)?.n ?? 0} now={edits.err(b.id)?.now} />
                          <p className="text-[11px] text-ink-3">分からない数字・固有名詞は「○」のまま残してください。○ が残っている答えは、まだ完成扱いになりません。</p>
                          {b.sealed && <SealReason adminOnly />}
                          {edits.err(b.id) && <p role="alert" className="text-[13px] text-warm whitespace-pre-line break-words">{edits.err(b.id)!.text}</p>}
                          <div className="flex gap-2"><button className="btn-primary" type="submit"><span data-admin-only>確定</span><span data-member-only>保存する（担当者の承認待ち）</span></button><button type="button" data-cancel className="btn-text" onClick={() => edits.close(b.id)}>やめる</button></div>
                        </form>
                      ) : b.counter_message ? (
                        <>
                          <p className="text-[14px] leading-snug"><span className="text-[11px] text-ink-3 mr-1.5">⑤</span><WithHoles text={b.counter_message} /></p>
                          <p className="text-[13px] text-ink-2 leading-snug mt-1"><span className="text-[11px] text-ink-3 mr-1.5">⑥ なぜなら</span>{b.because ? <WithHoles text={becauseBody(b.because)} /> : <span className="text-warm">（根拠が空です）</span>}</p>
                          <p className="text-[11px] mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span className={tagText[b.because_tag] ?? "text-hypo"}>{EVIDENCE_TAG_LABEL[b.because_tag] ?? b.because_tag}</span>
                            {hole && <span className="text-warm font-semibold">○ の穴があります（埋めると完成）</span>}
                            {b.counter_approved_at && done ? <span className="text-navy">承認済</span> : b.counter_by === "ai" ? <span className="text-ink-3">AIの下書き</span> : null}
                            {b.sealed && <SealBadge label={b.sealed} />}
                          </p>
                          <div className="flex flex-wrap gap-2 mt-2">
                            {!b.counter_approved_at && <form action={quick(b.id)}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="approve" /><input type="hidden" name="shown" value={b.counter_message ?? ""} /><input type="hidden" name="shown_because" value={b.because ?? ""} /><input type="hidden" name="shown_tag" value={b.because_tag} /><button className={OPT + " border-navy bg-navy text-on-accent font-semibold hover:brightness-110"} type="submit">このままでよい</button></form>}
                            <button type="button" data-edit className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} onClick={() => edits.open(b.id)}>{hole ? "穴を埋める・直す" : "直す"}</button>
                            {!b.sealed && <form action={redraft(b.id)} data-busy-timeout="300000" data-busy-label="AIが別の答えを作っています。1分ほどかかることがあります。このままお待ちください…"><input type="hidden" name="id" value={b.id} /><button className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} type="submit">AIに別の答えを頼む</button></form>}
                            {b.counter_approved_at && !b.sealed && <form action={quick(b.id)}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="reopen" /><button className="btn-text text-xs" type="submit">承認を外す</button></form>}
                          </div>
                          {edits.err(b.id) && <p role="alert" data-retry-notice className="text-[13px] text-warm mt-2">{edits.err(b.id)!.text}</p>}
                          {!b.sealed && <HistoryPick b={b} act={restore(b.id)} />}
                        </>
                      ) : (
                        <>
                          <button type="button" data-edit onClick={() => edits.open(b.id)} className="text-[14px] text-warm hover:underline underline-offset-4 text-left">それなら…？　← 先回りの答えを書く</button>
                          {edits.err(b.id) && <p role="alert" className="text-[13px] text-warm mt-2">{edits.err(b.id)!.text}</p>}
                          <HistoryPick b={b} act={restore(b.id)} />
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
