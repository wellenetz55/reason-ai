"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { callAction, endBusy } from "@/lib/callAction";
import { showResultNotice } from "@/components/ResultForm";

/** 送った結果。notice はできたときに出す文、warn は「できたが、続きが要る」とき */
export type KeepResult = { ok: boolean; error?: string; notice?: string; warn?: boolean };

/**
 * 何かを足す・登録するフォーム。できなかったときは、書いた文・選んだ値を欄に残したまま、フォームの中に理由を出す。
 * できたときだけ欄を空に戻し、できたことを同じ場所に出す。別の画面へは送らない（同じ画面のほかの欄の、書きかけの文を消さないため）
 */
export function KeepForm({ action, className, noticeClassName = "", noticeLink, keep = false, children }: {
  action: (fd: FormData) => Promise<KeepResult>; className?: string; noticeClassName?: string;
  /** 猶予期間（閲覧のみ）でも残すフォーム（質問・エラーレポート。globals.css の data-keep） */ keep?: boolean;
  /** できたことの文に続けて出すリンク（登録したものの一覧など） */ noticeLink?: { href: string; label: string }; children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const clearing = useRef(false); // できたときの初期化だけを通す（送信のあとに自動で行われる初期化は止める）
  const [res, setRes] = useState<KeepResult | null>(null);
  // 同じ画面のほかの操作（競合を外す など）をしたとき・別の画面へ移ったときは、前の結果の文を消す（書いた文は残る）
  useEffect(() => {
    const onSubmit = (e: Event) => { if (e.target !== ref.current) setRes(null); };
    document.addEventListener("submit", onSubmit, true);
    return () => { document.removeEventListener("submit", onSubmit, true); setRes(null); };
  }, []);
  const text = res ? (res.ok ? res.notice : res.error ?? "登録できませんでした。少し待って、もう一度お試しください。") : null;
  return (
    <form ref={ref} className={className} {...(keep ? { "data-keep": true } : {})} onReset={(e) => { if (!clearing.current) e.preventDefault(); }} action={async (fd) => {
      setRes(null);
      showResultNotice(null); // 前の操作（ResultForm）の知らせを、この操作の結果と並べて残さない
      const r: KeepResult = await callAction(() => action(fd));
      if (!r.ok) endBusy(); // できなかったときは画面が描き直されないこともあるので、送信中の表示をここで戻す
      if (r.ok) { clearing.current = true; ref.current?.reset(); clearing.current = false; }
      setRes(r);
    }}>
      {children}
      {text && (res!.ok && !res!.warn
        ? <p role="status" className={`rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] leading-relaxed break-words ${noticeClassName}`}>{text}{noticeLink && <a href={noticeLink.href} className="ml-2 underline underline-offset-4 whitespace-nowrap">{noticeLink.label}</a>}</p>
        : <p role="alert" className={`rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[13px] leading-relaxed break-words ${noticeClassName}`}>{text}</p>)}
    </form>
  );
}
