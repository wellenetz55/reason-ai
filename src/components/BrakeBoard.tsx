"use client";
import { valueBody, experienceBody, quoteBody } from "@/lib/subject";
import { useState } from "react";
import { useEdits } from "@/lib/useEdits";
import { SealReason, SealBadge } from "@/components/SealReason";
import { saveBrakeWithResult, addBrake } from "@/app/(app)/sheet/brakes/actions";
import { callAction } from "@/lib/callAction";
import { ResultForm, LostText, keepLostText, showResultNotice } from "@/components/ResultForm";
import { brakeMark } from "@/lib/editBase";
import { nl } from "@/lib/limits";
import { BRAKE_KINDS, BRAKE_SOURCES, BRAKE_SOURCE_LABEL, EVIDENCE_TAG_LABEL } from "@/lib/brakes";
import { GrowText } from "@/components/GrowText";

export type BrakeRow = { id: string; seq: number; value_raw: string | null; experience: string | null };
export type Brake = { id: string; row_id: string; kind: string; customer_words: string | null; source_tag: string | null; evidence_tag: string; status: string; created_by: string; approved_at: string | null; sealed?: string | null };

const tagCls: Record<string, string> = { fact: "tag-fact", verify: "tag-verify", hypothesis: "tag-hypo" };
const tagText: Record<string, string> = { fact: "text-fact", verify: "text-verify", hypothesis: "text-hypo" };

/** ブレーキ1枚の、いま保存されている内容（出所は保存されているままの値） */
type Now = { words: string; source: string; tag: string };
/** 編集欄で選べる出所にそろえる（「AIの推測」は、御社が直すと「自社の実感」になる） */
const pickSource = (s: string) => (!s || s === "ai" ? "own" : s);

function Fields({ words, source, tag, rev = 0, opened, now }: { words?: string; source?: string; tag?: string; /** 保存に失敗するたびに変わる数 */ rev?: number; /** 「直す」を開いたときの内容（自分で足すときは無し） */ opened?: Now; /** 開いているあいだに変わっていた、いまの内容 */ now?: Now }) {
  // 欄の中身は state で持つ（保存できなかったとき、送信後のフォームの初期化で書いた文・選んだ値が消えないように。select は、失敗のたびに、選んだ値を初期値にして作り直す）
  const [w, setW] = useState(words ?? "");
  const [s, setS] = useState(source ?? "own");
  const [t, setT] = useState(tag ?? "hypothesis");
  const [base, setBase] = useState(opened);
  const [seen, setSeen] = useState(rev);
  // 変わっていて保存されなかったとき：書き換えていない欄だけ、いまの内容に入れ替える（書いた文は残す）
  if (rev !== seen) {
    setSeen(rev);
    if (now && base) {
      // 出所・印は言葉に付くもの。御社が言葉を書き換えていたら、別の文の出所・印を付けない
      if (nl(w) === nl(base.words)) {
        setW(now.words);
        if (s === pickSource(base.source)) setS(pickSource(now.source));
        if (t === base.tag) setT(now.tag);
      }
      setBase(now);
    }
  }
  return (
    <>
      {base && <><input type="hidden" name="base" value={base.words} /><input type="hidden" name="base_mark" value={brakeMark(base.source, base.tag)} /></>}
      <LostText rev={rev} text={`お客様の心の声：${w}`} />
      <GrowText multiline name="words" data-sealed data-seal-base={words ?? ""} value={w} onChange={(e) => setW(e.target.value)} rows={2} required maxLength={400} onInput={(e) => e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "お客様の心の声を入力してください（空白だけでは保存できません）")} placeholder="お客様の心の声（例：本当にうちの規模でも同じ結果が出るのか）" className="w-full border-b hairline py-1 text-[14px] bg-transparent" />
      <div className="flex flex-wrap gap-3 items-end text-[12px] mt-2">
        <label className="block max-w-full"><span className="block text-[11px] text-ink-3">どこから出た言葉か</span>
          <select key={`s${rev}`} name="source" defaultValue={s} onChange={(e) => setS(e.target.value)} className="max-w-full border-b hairline py-1 bg-transparent">
            {BRAKE_SOURCES.filter((x) => x.key !== "ai").map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select>
        </label>
        <label className="block max-w-full"><span className="block text-[11px] text-ink-3">根拠タグ（確かさ）</span>
          <select key={`t${rev}`} name="tag" defaultValue={t} onChange={(e) => setT(e.target.value)} className="max-w-full border-b hairline py-1 bg-transparent">
            <option value="fact">事実（実際に言われた）</option><option value="verify">要確認</option><option value="hypothesis">仮説</option>
          </select>
        </label>
        <span className="text-ink-3">400字まで</span>
      </div>
    </>
  );
}

/** 組ごとに 不信／不要／不適／不急 のカードを並べる。直す／承認／外す／自分で追加 */
export function BrakeBoard({ rows, brakes }: { rows: BrakeRow[]; brakes: Brake[] }) {
  // 開いている「直す」の欄（ブレーキの id）・「＋ 自分で書く」の欄（`${rowId}:${kind}`）と、できなかった理由。書きかけのまま別の欄を開いても消えない
  const edits = useEdits<Now>();
  edits.prune((id) => brakes.some((b) => b.id === id && b.status === "active") || rows.some((r) => id.startsWith(`${r.id}:`)));
  const byRow = new Map<string, Brake[]>();
  for (const b of brakes) { const l = byRow.get(b.row_id) ?? []; l.push(b); byRow.set(b.row_id, l); }
  if (rows.length === 0) return <p className="text-sm text-ink-3">まだ組がありません。STEP 1・2 で提供価値・体験価値の組を残してください。</p>;
  return (
    <ol className="space-y-8">
      {rows.map((r) => {
        const list = byRow.get(r.id) ?? [];
        const active = list.filter((b) => b.status === "active");
        const dropped = list.filter((b) => b.status !== "active");
        return (
          <li key={r.id} className="rounded-[var(--radius)] border hairline overflow-hidden">
            <div className="bg-paper-2 px-5 py-3 flex items-start gap-3">
              <span className="num text-xs text-ink-3 w-6 pt-1">{r.seq}</span>
              <div className="flex-1 min-w-0">
                <p className="serif text-[16px] leading-snug"><span className="text-[11px] text-ink-3 font-normal mr-1.5">御社は</span>{valueBody(r.value_raw)}</p>
                {r.experience && <p className="text-[13px] text-ink-2 mt-0.5"><span className="text-[11px] text-ink-3 mr-1.5">だから、お客様は</span>{experienceBody(r.experience)}</p>}
              </div>
              <span className="text-[11px] text-ink-3 whitespace-nowrap pt-1">{active.length === 0 ? "ブレーキなし" : `${new Set(active.map((b) => b.kind)).size}/4 種類`}</span>
            </div>
            <div className="grid grid-cols-1 gap-px bg-hair md:grid-cols-2 xl:grid-cols-4">
              {BRAKE_KINDS.map((k) => {
                const items = active.filter((b) => b.kind === k.key);
                const addKey = `${r.id}:${k.key}`;
                return (
                  <div key={k.key} className="bg-paper px-4 py-3 min-h-[120px] flex flex-col">
                    <p className="text-[11px] font-semibold tracking-[0.08em] text-ink-3">{k.label}<span className="font-normal ml-1.5 text-ink-3">{k.one}</span></p>
                    <div className="mt-2 space-y-3 flex-1">
                      {items.map((b) => {
                        const open = edits.isOpen(b.id);
                        const ok = !!b.approved_at;
                        return (
                          <div key={b.id} className={`pl-3 tag-line ${tagCls[b.evidence_tag] ?? "tag-hypo"}`}>
                            {open ? (
                              <form action={async (fd) => { showResultNotice(null); const r = await callAction(() => saveBrakeWithResult(fd)); if (r.ok) edits.close(b.id); else if ("moved" in r && r.moved) { edits.close(b.id); showResultNotice(r.error ?? null); keepLostText(`お客様の心の声：${String(fd.get("words") ?? "")}`); } else edits.setErr(b.id, { text: r.error ?? "保存できませんでした。", now: "now" in r ? r.now : undefined }); }}>
                                <input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="fix" />
                                <Fields words={b.customer_words ?? ""} source={pickSource(b.source_tag ?? "")} tag={b.evidence_tag} rev={edits.err(b.id)?.n ?? 0} opened={{ words: b.customer_words ?? "", source: b.source_tag ?? "", tag: b.evidence_tag }} now={edits.err(b.id)?.now} />
                                {b.sealed && <SealReason />}{edits.err(b.id) && <p role="alert" className="mt-2 text-[13px] text-warm whitespace-pre-line break-words">{edits.err(b.id)!.text}</p>}<div className="flex gap-2 mt-2"><button className="btn-primary" type="submit"><span data-admin-only>確定</span><span data-member-only>直す（担当者の承認待ち）</span></button><button type="button" data-cancel className="btn-text" onClick={() => edits.close(b.id)}>やめる</button></div>
                              </form>
                            ) : (
                              <>
                                <p className="text-[14px] leading-snug">「{quoteBody(b.customer_words)}」</p>
                                <p className="text-[11px] mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                                  <span className={tagText[b.evidence_tag] ?? "text-hypo"}>{EVIDENCE_TAG_LABEL[b.evidence_tag] ?? b.evidence_tag}</span>
                                  <span className="text-ink-3">{BRAKE_SOURCE_LABEL[b.source_tag ?? ""] ?? "出所なし"}</span>
                                  {ok ? <span className="text-navy">承認済</span> : b.created_by === "ai" ? <span className="text-ink-3">AIの下書き</span> : null}
                                  {b.sealed && <SealBadge label={b.sealed} />}
                                </p>
                                <div className="flex flex-wrap gap-x-3 mt-1">
                                  <button type="button" data-edit className="btn-text text-xs" onClick={() => edits.open(b.id)}>直す</button>
                                  {!ok && <ResultForm action={saveBrakeWithResult}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="approve" /><input type="hidden" name="shown" value={b.customer_words ?? ""} /><input type="hidden" name="shown_mark" value={brakeMark(b.source_tag, b.evidence_tag)} /><button className="btn-text text-xs" type="submit">承認</button></ResultForm>}
                                  {!b.sealed && <ResultForm done="ブレーキを外しました。この組の下の「外したブレーキ」から戻せます。" action={saveBrakeWithResult}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="drop" /><button className="btn-text text-xs text-ink-3" type="submit">外す</button></ResultForm>}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                      {edits.isOpen(addKey) ? (
                        <form action={async (fd) => { showResultNotice(null); const r = await callAction(() => addBrake(fd)); if (r.ok) edits.close(addKey); else if ("moved" in r && r.moved) { edits.close(addKey); showResultNotice(r.error ?? null); keepLostText(`お客様の心の声：${String(fd.get("words") ?? "")}`); } else edits.setErr(addKey, { text: r.error ?? "保存できませんでした。" }); }} className="pl-3 border-l-2 border-dashed border-ink-3">
                          <input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="kind" value={k.key} />
                          <Fields rev={edits.err(addKey)?.n ?? 0} />
                          {edits.err(addKey) && <p role="alert" className="mt-2 text-[13px] text-warm">{edits.err(addKey)!.text}</p>}
                          <div className="flex gap-2 mt-2"><button className="btn-primary" type="submit">追加</button><button type="button" data-cancel className="btn-text" onClick={() => edits.close(addKey)}>やめる</button></div>
                        </form>
                      ) : (
                        <button type="button" data-edit className="text-[12px] text-ink-3 hover:text-ink underline underline-offset-4" onClick={() => edits.open(addKey)}>＋ 自分で書く</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {dropped.length > 0 && (
              <details className="px-5 py-2 text-[12px] text-ink-3 bg-paper-2 border-t hairline">
                <summary className="cursor-pointer">外したブレーキ（{dropped.length}）</summary>
                <ul className="mt-1 space-y-1">
                  {dropped.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-x-3">
                      <span className="line-through">{BRAKE_KINDS.find((k) => k.key === b.kind)?.label}：{b.customer_words}</span>
                      {b.sealed ? <span className="text-[11px] text-navy">{b.sealed}の封の時点で外していたため、戻せません</span> : <ResultForm done={`ブレーキを「${BRAKE_KINDS.find((k) => k.key === b.kind)?.label ?? ""}」の欄に戻しました。`} action={saveBrakeWithResult}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="restore" /><button className="btn-text text-xs" type="submit">戻す</button></ResultForm>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}
