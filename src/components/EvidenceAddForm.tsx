"use client";
import { useState } from "react";
import { addEvidence } from "@/app/(app)/sheet/evidence/actions";
import { EVIDENCE_KINDS, claimKey } from "@/lib/evidence";
import { GrowText } from "@/components/GrowText";
import { callAction } from "@/lib/callAction";
import { keepLostText, showDoneNotice, showResultNotice } from "@/components/ResultForm";

/** STEP 7：組ごとの「証拠を足す」フォーム */
export function EvidenceAddForm({ rowId, claims }: { rowId: string; claims: { ref: string; label: string; text: string; show: string }[] }) {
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
  const seen = claims.find((c) => c.ref === claimValue);
  return (
    <form action={async (fd) => {
      showResultNotice(null); // 前の操作の知らせを消す（足せなかったときに、前の「足しました」が残って見えないように）
      const from = window.location.pathname;
      const res = await callAction(() => addEvidence(fd));
      // 足せたら、これまでどおり欄を最初の状態に戻す
      if (res.ok) { setErr(null); setWhat(""); setContent(""); setSource(""); setClaim(claims[0]?.ref ?? ""); setKind("own_fact");
        // 足した証拠はこの欄より上に並び、欄は空に戻るので、足せたことと行き先を知らせる（待つ間に別の画面へ移っていたら出さない）
        if (window.location.pathname === from) showDoneNotice("waiting" in res && res.waiting ? "候補として足しました。担当者が採用すると、証拠になります。" : "証拠を足しました。この組の「ついている証拠」に入っています。");
      }
      else if ("moved" in res && res.moved) {
        showResultNotice(res.error ?? null);
        keepLostText(`証拠の内容：${content}${what.trim() ? `　何を裏づけるか：${what}` : ""}${source.trim() ? `　出所：${source}` : ""}`);
      }
      else setErr(res.error ?? "保存できませんでした。少し待って、もう一度お試しください。");
      setRev((n) => n + 1);
    }} className="px-4 pb-4 pt-1 space-y-3 text-[13px]">
      <input type="hidden" name="row_id" value={rowId} />
      {/* 見ていた「なぜなら」の文の印。別の画面で書き直されていないかを、サーバで確かめる */}
      <input type="hidden" name="claim_key" value={seen ? claimKey(seen.ref, seen.text) : ""} />
      <label className="block"><span className="text-[11px] text-ink-3">どの「なぜなら」を裏づけるか</span>
        <select key={`c${rev}`} name="claim_ref" defaultValue={claimValue} onChange={(e) => setClaim(e.target.value)} className="block w-full border-b hairline py-1 bg-transparent">
          {claims.map((c) => <option key={c.ref} value={c.ref}>{c.label}：{c.show.slice(0, 40)}{c.show.length > 40 ? "…" : ""}</option>)}
          <option value="">その他（この組全体）</option>
        </select>
      </label>
      <label className="block"><span className="text-[11px] text-ink-3">何を裏づけるか（一言）</span>
        <GrowText name="what" value={what} onChange={(e) => setWhat(e.target.value)} maxLength={100} className="block w-full border-b hairline py-1 bg-transparent" placeholder="例：納期を守っていること" /></label>
      <label className="block"><span className="text-[11px] text-ink-3">内容（お客様の言葉・数字・認定など。聞いたまま、書かれたままに）</span>
        {/* 空白・改行だけでは送らない（サーバは保存せず、押しても何も起きないように見えるため） */}
        <GrowText multiline name="content" value={content} onChange={(e) => setContent(e.target.value)} required rows={3} maxLength={2000} onInput={(e) => e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "証拠の内容を入力してください（空白だけでは足せません）")} className="w-full border-b hairline py-1 bg-transparent" /></label>
      <div className="flex flex-wrap gap-4">
        <label><span className="text-[11px] text-ink-3 block">種類</span>
          <select key={`k${rev}`} name="kind" defaultValue={kind} onChange={(e) => setKind(e.target.value)} className="border-b hairline py-1 bg-transparent">
            {EVIDENCE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select></label>
        <label className="flex-1 min-w-[200px]"><span className="text-[11px] text-ink-3 block">出所（誰が・どこで・いつ）</span>
          <GrowText name="source" value={source} onChange={(e) => setSource(e.target.value)} maxLength={300} className="block w-full border-b hairline py-1 bg-transparent" placeholder="例：サンプル工業 購買部 2026年9月のアンケート" /></label>
      </div>
      {err && <p role="alert" className="text-[13px] text-warm">{err}</p>}
      <button className="btn-primary" type="submit">この証拠を足す</button>
    </form>
  );
}
