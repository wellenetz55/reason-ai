"use client";
import { useEffect, useRef, useState } from "react";
import { issueSignInLink } from "@/app/(admin)/admin/actions";
import { callAction, endBusy } from "@/lib/callAction";

/**
 * 会社ページの「サインインリンクを発行」。リンクは操作の返事として受け取り、この部品の中だけで持つ（URL・クッキー・履歴に残さない）。
 * 画面は描き直さない（描き直すと、発行したリンクや、同じ画面のほかの欄の書きかけが消えるため）
 */
export function SignInLinkForm({ companyId }: { companyId: string }) {
  const [res, setRes] = useState<{ url?: string; to?: string; error?: string } | null>(null);
  const here = useRef(true); // この画面を開いたままか（待つ間に移ったら false）
  const turn = useRef(0); // 何回目の発行か（移ったあとに届いた返事を、戻ってきた画面に出さない）
  useEffect(() => { here.current = true; return () => { here.current = false; turn.current++; setRes(null); }; }, []); // 別の画面へ移ったら消す（戻ってきても出さない）
  return (
    <>
      <form onReset={(e) => e.preventDefault()} className="mt-2 flex flex-wrap gap-3 items-center" action={async (fd) => {
        setRes(null);
        const mine = ++turn.current;
        const r = await callAction(() => issueSignInLink(fd));
        endBusy(); // 画面の描き直しが来ないので、送信中の表示をここで戻す
        if (!here.current || mine !== turn.current) return;
        setRes(r.ok && "url" in r ? { url: r.url, to: r.to } : { error: r.error ?? "リンクを発行できませんでした。少し待って、もう一度「発行」を押してください。" });
      }}>
        <input type="hidden" name="company_id" value={companyId} />
        <input type="email" name="email" required placeholder="担当者のメールアドレス" className="border-b hairline py-1 text-sm num w-80 max-w-full" />
        <button className="btn-text" type="submit">発行</button>
      </form>
      {res?.error && <p role="alert" className="text-xs text-warm mt-2">{res.error}</p>}
      {res?.url && (
        <div role="status" className="mt-3 rounded-[var(--radius)] bg-navy-soft px-4 py-3">
          <p className="text-[11px] text-navy font-semibold"><span className="num">{res.to}</span> 宛てに発行しました（この画面を離れると消えます。いまコピーして、本人にだけ送ってください）</p>
          <p className="num text-[12px] break-all mt-1 select-all">{res.url}</p>
        </div>
      )}
    </>
  );
}
