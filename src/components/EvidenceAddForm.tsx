"use client";
import { addEvidence } from "@/app/(app)/sheet/evidence/actions";
import { EVIDENCE_KINDS } from "@/lib/evidence";

/** STEP 7：組ごとの「証拠を足す」フォーム */
export function EvidenceAddForm({ rowId, claims }: { rowId: string; claims: { ref: string; label: string; text: string }[] }) {
  return (
    <form action={addEvidence} className="px-4 pb-4 pt-1 space-y-3 text-[13px]">
      <input type="hidden" name="row_id" value={rowId} />
      <label className="block"><span className="text-[11px] text-ink-3">どの「なぜなら」を裏づけるか</span>
        <select name="claim_ref" defaultValue={claims[0]?.ref ?? ""} className="block w-full border-b hairline py-1 bg-transparent">
          {claims.map((c) => <option key={c.ref} value={c.ref}>{c.label}：{c.text.slice(0, 40)}{c.text.length > 40 ? "…" : ""}</option>)}
          <option value="">その他（この組全体）</option>
        </select>
      </label>
      <label className="block"><span className="text-[11px] text-ink-3">何を裏づけるか（一言）</span>
        <input name="what" maxLength={100} className="w-full border-b hairline py-1 bg-transparent" placeholder="例：納期を守っていること" /></label>
      <label className="block"><span className="text-[11px] text-ink-3">内容（お客様の言葉・数字・認定など。聞いたまま、書かれたままに）</span>
        {/* 空白・改行だけでは送らない（サーバは保存せず、押しても何も起きないように見えるため） */}
        <textarea name="content" required rows={3} maxLength={2000} onInput={(e) => e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "証拠の内容を入力してください（空白だけでは足せません）")} className="w-full border-b hairline py-1 bg-transparent" /></label>
      <div className="flex flex-wrap gap-4">
        <label><span className="text-[11px] text-ink-3 block">種類</span>
          <select name="kind" defaultValue="own_fact" className="border-b hairline py-1 bg-transparent">
            {EVIDENCE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select></label>
        <label className="flex-1 min-w-[200px]"><span className="text-[11px] text-ink-3 block">出所（誰が・どこで・いつ）</span>
          <input name="source" maxLength={300} className="w-full border-b hairline py-1 bg-transparent" placeholder="例：サンプル工業 購買部 2026年9月のアンケート" /></label>
      </div>
      <button className="btn-primary" type="submit">この証拠を足す</button>
    </form>
  );
}
