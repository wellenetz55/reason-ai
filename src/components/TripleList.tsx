"use client";
import { valueBody, experienceBody } from "@/lib/subject";
import { useState } from "react";
import { useEdits } from "@/lib/useEdits";
import { saveTripleWithResult } from "@/app/(app)/sheet/trust/actions";
import { callAction } from "@/lib/callAction";
import { ResultForm, LostText, keepLostText, showResultNotice } from "@/components/ResultForm";
import { BECAUSE_TYPES, becauseBody } from "@/lib/because";
import { SealReason, SealBadge } from "@/components/SealReason";
import { Blanks } from "@/components/Blanks";
import { findBlank } from "@/lib/vague";
import { nl } from "@/lib/limits";
import { markOf } from "@/lib/editBase";
import { GrowText } from "@/components/GrowText";

type Row = {
  id: string; seq: number; value_raw: string | null; experience_value_v1: string | null; experience_value: string | null;
  because_phrase: string | null; because_tag: string | null; because_only_us: boolean; because_by: string | null; trust_axis: string | null;
  sealed?: string | null;
};
const TAG: Record<string, string> = { fact: "事実", verify: "要確認", hypothesis: "仮説" };
const tagCls: Record<string, string> = { fact: "tag-fact", verify: "tag-verify", hypothesis: "tag-hypo" };

/** 編集欄を開いているあいだに変わっていた、いま保存されている内容 */
type Now = { experience: string; because: string; tag: string; type: string; only: boolean };

/** 「直す」の欄。中身は state で持つ（保存できなかったとき、送信後のフォームの初期化で書いた文・選んだ値が消えないように。select・チェックは、失敗のたびに、選んだ値を初期値にして作り直す） */
function EditFields({ r, rev, now }: { r: Row; /** 保存に失敗するたびに変わる数 */ rev: number; now?: Now }) {
  const [exp, setExp] = useState(r.experience_value ?? r.experience_value_v1 ?? "");
  const [bec, setBec] = useState(r.because_phrase ?? "");
  const [type, setType] = useState(r.trust_axis ?? "");
  const [tag, setTag] = useState(r.because_tag ?? "hypothesis");
  const [only, setOnly] = useState(r.because_only_us);
  // 開いたときの内容。開いているあいだに保存済みの文が変わっていないかを、サーバで確かめる
  const [base, setBase] = useState<Now>({ experience: exp, because: bec, tag, type, only });
  const [seen, setSeen] = useState(rev);
  // 変わっていて保存されなかったとき：書き換えていない欄だけ、いまの内容に入れ替える（書いた文は残す）
  if (rev !== seen) {
    setSeen(rev);
    if (now) {
      if (nl(exp) === nl(base.experience)) setExp(now.experience);
      // 印・種類・「当社しか」は「なぜなら」に付くもの。御社が「なぜなら」を書き換えていたら、別の文（AIの下書きなど）の印を付けない
      if (nl(bec) === nl(base.because)) {
        setBec(now.because);
        if (tag === base.tag) setTag(now.tag);
        if (type === base.type) setType(now.type);
        if (only === base.only) setOnly(now.only);
      }
      setBase(now);
    }
  }
  const blank = findBlank(exp, bec);
  const sealedB = r.because_by !== "ai" && r.because_tag === "fact" ? "" : undefined;
  return (
    <>
      <LostText rev={rev} text={`だから、お客様は ${exp}${bec.trim() ? `　なぜなら ${bec}` : ""}`} />
      <input type="hidden" name="base_experience" value={base.experience} /><input type="hidden" name="base_because" value={base.because} />
      <input type="hidden" name="base_mark" value={markOf(base.tag, base.type, base.only)} />
      <label className="block"><span className="text-[11px] text-ink-3">だから、お客様は</span>
        <GrowText multiline name="experience" data-sealed data-seal-base={r.experience_value ?? ""} value={exp} onChange={(e) => setExp(e.target.value)} rows={2} maxLength={500} placeholder="〜と感じることができる" className="w-full border-b hairline py-1 text-[15px]" /></label>
      {/* この欄を空で保存すると、一覧・Excel・AIへの材料には STEP 1・2 の文が使われる。押す前に知らせる */}
      {!exp.trim() && !!r.experience_value_v1?.trim() && <p className="text-[12px] text-warm leading-relaxed">この欄を空のまま保存すると、STEP 1・2 の文（{experienceBody(r.experience_value_v1)}）が使われます。</p>}
      <label className="block"><span className="text-[11px] text-ink-3">なぜなら</span>
        <GrowText multiline name="because" data-sealed={sealedB} data-seal-base={r.because_phrase ?? ""} value={bec} onChange={(e) => setBec(e.target.value)} rows={2} maxLength={500} placeholder="〜だから（プロセス・数字・資格・体制・保証など、御社がどうやってそれを実現するか）" className="w-full border-b hairline py-1 text-[15px]" /></label>
      <p className="text-[11px] text-ink-3">それぞれ500字まで</p>
      {blank && <p className="text-[12px] text-warm leading-relaxed">「{blank}」は、AIが分からなかったところの空欄です。御社の数字や言葉に書き換えてください。分からないときは、その部分を外した文にしても構いません。</p>}
      <div className="flex flex-wrap gap-4 items-end text-[13px]">
        <label className="block max-w-full"><span className="block text-[11px] text-ink-3">根拠の種類（近いものを1つ）</span>
          <select key={`y${rev}`} name="type" defaultValue={type} onChange={(e) => setType(e.target.value)} className="max-w-full border-b hairline py-1">
            <option value="">選んでいません</option>
            {BECAUSE_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </label>
        <label className="block max-w-full"><span className="block text-[11px] text-ink-3">根拠タグ（確かさ）</span>
          <select key={`t${rev}`} name="tag" data-sealed={sealedB} data-seal-base={r.because_tag ?? "hypothesis"} defaultValue={tag} onChange={(e) => setTag(e.target.value)} className="max-w-full border-b hairline py-1">
            <option value="fact">事実</option><option value="verify">要確認</option><option value="hypothesis">仮説</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5"><input key={`o${rev}`} type="checkbox" name="only_us" value="1" defaultChecked={only} onChange={(e) => setOnly(e.target.checked)} />「当社しかありません」と言える</label>
      </div>
    </>
  );
}

/** 三連（提供価値／体験価値／なぜなら）の一覧と編集 */
export function TripleList({ rows }: { rows: Row[] }) {
  const edits = useEdits<Now>(); // 開いている「直す」の欄と、できなかった理由（組ごと。書きかけのまま別の組を開いても消えない）
  edits.prune((id) => rows.some((r) => r.id === id));
  if (rows.length === 0) return <p className="text-sm text-ink-3">まだ組がありません。STEP 1 で提供価値・体験価値を出してください。</p>;
  return (
    <ol className="divide-y divide-hair">
      {rows.map((r) => {
        const exp = r.experience_value ?? r.experience_value_v1;
        const hasB = !!r.because_phrase;
        const aiB = hasB && r.because_by === "ai";
        const open = edits.isOpen(r.id);
        const blank = findBlank(exp, r.because_phrase); // AIが分からず空けた所（【要：実数】など）が残っているか
        return (
          <li key={r.id} className={`py-5 pl-4 tag-line ${hasB ? tagCls[r.because_tag ?? "hypothesis"] : "tag-none"}`}>
            <div className="flex items-start gap-4">
              <span className="num text-xs text-ink-3 w-6 pt-1.5">{r.seq}</span>
              <div className="flex-1 min-w-0">
                <p className="serif text-[17px] leading-snug"><span className="text-[11px] text-ink-3 font-normal mr-1.5">御社は</span>{valueBody(r.value_raw)}</p>
                {open ? (
                  <form action={async (fd) => { showResultNotice(null); const res = await callAction(() => saveTripleWithResult(fd)); if (res.ok) edits.close(r.id); else if ("moved" in res && res.moved) { edits.close(r.id); const bec = String(fd.get("because") ?? "").trim(); showResultNotice(res.error ?? null); keepLostText(`だから、お客様は ${String(fd.get("experience") ?? "")}${bec ? `　なぜなら ${bec}` : ""}`); } else edits.setErr(r.id, { text: res.error ?? "保存できませんでした。", now: "now" in res ? res.now : undefined }); }} className="mt-3 space-y-3">
                    <input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="fix" />
                    <EditFields r={r} rev={edits.err(r.id)?.n ?? 0} now={edits.err(r.id)?.now} />
                    {r.sealed && <SealReason adminOnly />}
                    {edits.err(r.id) && <p role="alert" className="text-[13px] text-warm whitespace-pre-line break-words">{edits.err(r.id)!.text}</p>}
                    <p data-member-only className="text-[12px] text-ink-2 leading-relaxed">「なぜなら」・根拠の種類・根拠タグなどを変えると、御社の担当者（主担当）の承認待ちになります。</p>
                    <div className="flex gap-2"><button className="btn-primary" type="submit"><span data-admin-only>確定</span><span data-member-only>保存する</span></button><button type="button" data-cancel className="btn-text" onClick={() => edits.close(r.id)}>やめる</button></div>
                  </form>
                ) : (
                  <>
                    <p className="text-[15px] leading-snug mt-1"><span className="text-[11px] text-ink-3 mr-1.5">だから、お客様は</span>{exp != null ? <Blanks text={experienceBody(exp)} /> : <span className="text-warm">（体験価値が空です）</span>}</p>
                    {hasB ? (
                      <p className="text-[15px] leading-snug mt-1"><span className="text-[11px] text-ink-3 mr-1.5">なぜなら</span><Blanks text={becauseBody(r.because_phrase)} /></p>
                    ) : (
                      <button type="button" data-edit onClick={() => edits.open(r.id)} className="mt-1 text-[14px] text-warm hover:underline underline-offset-4 text-left">なぜなら…？　← 根拠を書くと三連になります</button>
                    )}
                    <p className="text-[11px] text-ink-3 mt-1.5 flex flex-wrap gap-x-3">
                      {hasB && <span>{TAG[r.because_tag ?? "hypothesis"]}</span>}
                      {r.trust_axis && <span>{BECAUSE_TYPES.find((t) => t.key === r.trust_axis)?.label}</span>}
                      {aiB && <span className="text-verify">なぜならは承認待ち（AIの下書き、またはメンバーの修正）</span>}
                      {r.sealed && <SealBadge label={r.sealed} />}
                      {r.because_only_us && <span className="text-navy font-medium">当社しかありません</span>}
                    </p>
                    {blank && <p className="text-[12px] text-warm mt-1.5 leading-relaxed">「{blank}」の空欄が残っています。<span data-edit>「直す」を押して、御社の数字や言葉に書き換えてください。</span></p>}
                    <div className="mt-2 flex flex-wrap gap-1">
                      <button type="button" data-edit className="btn-text" onClick={() => edits.open(r.id)}>直す</button>
                      {aiB && (
                        <ResultForm action={saveTripleWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="approve" /><input type="hidden" name="shown" value={r.because_phrase ?? ""} /><input type="hidden" name="shown_value" value={r.value_raw ?? ""} /><input type="hidden" name="shown_experience" value={exp ?? ""} /><input type="hidden" name="shown_mark" value={markOf(r.because_tag, r.trust_axis, r.because_only_us)} /><button className="btn-text text-navy" type="submit">承認</button></ResultForm>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
