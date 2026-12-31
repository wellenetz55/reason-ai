"use client";
import { useState } from "react";
import { addEvidence } from "@/app/(app)/sheet/evidence/actions";
import { EVIDENCE_KINDS } from "@/lib/evidence";
import { callAction } from "@/lib/callAction";

/** STEP 7：組ごとの「証拠を足す」フォーム */
export function EvidenceAddForm({ rowId, claims }: { rowId: string; claims: { ref: string; label: string; text: string }[] }) {
  // 欄の中身は state で持つ（保存できなかったとき、送信後のフォームの初期化で書いた文・選んだ値が消えないように。
  // select は、送信のたびに、そのときの値を初期値にして作り直す）
  const [what, setWhat] = useState("");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [claim, setClaim] = useState(claims[0]?.ref ?? "");
  const [kind, setKind] = useState("own_fact");
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  // 選んでいた「なぜなら」が、書き直しなどで一覧から無くなっていたら、先頭（無ければ「その他」）に戻す
  const claimValue = claim === "" || claims.some((c) => c.ref === claim) ? claim : claims[0]?.ref ?? "";
  return (
    <form action={async (fd) => {
      const res = await callAction(() => addEvidence(fd));
      // 足せたら、これまでどおり欄を最初の状態に戻す
      if (res.ok) { setErr(null); setWhat(""); setContent(""); setSource(""); setClaim(claims[0]?.ref ?? ""); setKind("own_fact"); }
      else setErr(res.error ?? "保存できませんでした。少し待って、もう一度お試しください。");
      setRev((n) => n + 1);
    }} className="px-4 pb-4 pt-1 space-y-3 text-[13px]">
      <input type="hidden" name="row_id" value={rowId} />
      <label className="block"><span className="text-[11px] text-ink-3">どの「なぜなら」を裏づけるか</span>
        <select key={`c${rev}`} name="claim_ref" defaultValue={claimValue} onChange={(e) => setClaim(e.target.value)} className="block w-full border-b hairline py-1 bg-transparent">
          {claims.map((c) => <option key={c.ref} value={c.ref}>{c.label}：{c.text.slice(0, 40)}{c.text.length > 40 ? "…" : ""}</option>)}
          <option value="">その他（この組全体）</option>
        </select>
      </label>
      <label className="block"><span className="text-[11px] text-ink-3">何を裏づけるか（一言）</span>
        <input name="what" value={what} onChange={(e) => setWhat(e.target.value)} maxLength={100} className="w-full border-b hairline py-1 bg-transparent" placeholder="例：納期を守っていること" /></label>
      <label className="block"><span className="text-[11px] text-ink-3">内容（お客様の言葉・数字・認定など。聞いたまま、書かれたままに）</span>
        {/* 空白・改行だけでは送らない（サーバは保存せず、押しても何も起きないように見えるため） */}
        <textarea name="content" value={content} onChange={(e) => setContent(e.target.value)} required rows={3} maxLength={2000} onInput={(e) => e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "証拠の内容を入力してください（空白だけでは足せません）")} className="w-full border-b hairline py-1 bg-transparent" /></label>
      <div className="flex flex-wrap gap-4">
        <label><span className="text-[11px] text-ink-3 block">種類</span>
          <select key={`k${rev}`} name="kind" defaultValue={kind} onChange={(e) => setKind(e.target.value)} className="border-b hairline py-1 bg-transparent">
            {EVIDENCE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select></label>
        <label className="flex-1 min-w-[200px]"><span className="text-[11px] text-ink-3 block">出所（誰が・どこで・いつ）</span>
          <input name="source" value={source} onChange={(e) => setSource(e.target.value)} maxLength={300} className="w-full border-b hairline py-1 bg-transparent" placeholder="例：サンプル工業 購買部 2026年9月のアンケート" /></label>
      </div>
      {err && <p role="alert" className="text-[13px] text-warm">{err}</p>}
      <button className="btn-primary" type="submit">この証拠を足す</button>
    </form>
  );
}
