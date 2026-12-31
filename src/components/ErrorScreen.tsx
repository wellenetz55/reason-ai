"use client";
import { useEffect } from "react";
import { endBusy } from "@/lib/callAction";

/** 画面を出せなかったとき・押した操作の途中で通信が切れたときの画面（error.tsx から使う）。エラーの中身は画面に出さない */
export function ErrorScreen({ error }: { error: unknown }) {
  useEffect(() => {
    console.error(error);
    endBusy(); // 外枠に「お待ちください」の表示を残さない
  }, [error]);
  return (
    <div role="alert" className="max-w-[40em]">
      <h1 className="serif text-[24px] leading-tight">画面を表示できませんでした</h1>
      <p className="text-sm text-ink-2 mt-4 leading-relaxed">通信が途切れたか、処理が途中で止まりました。直前に押した操作は、反映されていないことがあります。通信を確かめて、画面を読み込み直してください。</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" className="btn-primary" onClick={() => window.location.reload()}>画面を読み込み直す</button>
        <button type="button" className="btn-text" onClick={() => window.location.assign("/")}>最初の画面へ</button>
      </div>
      <p className="text-[12px] text-ink-3 mt-6">何度か読み込み直しても出る場合は、少し時間をおくか、ベレネッツにご連絡ください。</p>
    </div>
  );
}
