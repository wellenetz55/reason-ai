"use client";
import { useState } from "react";
import { nl } from "@/lib/limits";

/**
 * 質問への返事の欄。開いているあいだに別の画面で返事が保存されたら、書きかけの文は残し、いまの返事を欄の上に出す
 * （出さないと、画面の描き直しのあとに押したとき、先の返事が気づかないまま替わるため）
 */
export function AnswerField({ body, answeredAt }: { body: string | null; answeredAt: string | null }) {
  const now = nl(body);
  const [text, setText] = useState(now);
  const [base, setBase] = useState(now);
  const [other, setOther] = useState(false);
  if (now !== base) {
    const untouched = text.trim() === base.trim() || text.trim() === now.trim();
    setBase(now);
    if (untouched) setText(now);
    setOther(!untouched);
  }
  return (
    <>
      <input type="hidden" name="seen_at" value={answeredAt ?? ""} />
      {other && text.trim() !== now.trim() && <p role="status" className="text-[12px] text-warm whitespace-pre-line break-words">この欄を書いているあいだに、返事が保存されました。いまお客様に出ている返事：「{now}」{"\n"}下の文は、まだ保存していません。押すと、下の文に替わります。</p>}
      <textarea name="answered_body" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="返事を書く（顧客の質問の直下に表示されます）" className="w-full border-b hairline py-2 text-sm" />
    </>
  );
}
