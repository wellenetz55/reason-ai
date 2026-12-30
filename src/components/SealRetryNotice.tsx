"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * 封をした言葉を直そうとして、理由が無く保存されなかったときの合図（?seal_retry=1）。
 * 画面を開いたあとに封をされた場合など、理由欄が出ていないまま送られたときに出す。
 * ?seal_retry=save は、封とは関係なく、保存そのものができなかったときの合図（STEP 6）。
 */
export function SealRetryNotice() {
  const [show, setShow] = useState<false | "reason" | "member" | "save">(false);
  // 同じ画面のまま合図つきのURLへ送られたときも拾えるよう、URLの変化のたびに見る（レイアウトは作り直されないため）
  const sp = useSearchParams();
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("seal_retry")) return;
    const kind = url.searchParams.get("seal_retry");
    setShow(kind === "member" ? "member" : kind === "save" ? "save" : "reason");
    url.searchParams.delete("seal_retry");
    // 第1引数は null（Next が自分の状態を写して、ルーター側のURLも合わせる。state を渡すと合わせず、同じ合図が次に来ても拾えない）
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [sp]);
  if (!show) return null;
  return (
    <div role="alert" className="fixed inset-x-0 top-3 z-50 mx-auto w-fit max-w-[92vw] rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm shadow-md flex items-start gap-3">
      <span>{show === "save" ? "保存できませんでした。選び直した・書いた内容は、元に戻っています。少し待って、もう一度入れて保存してください。続く場合は、左下の「エラーレポート」からお知らせください。" : show === "member" ? "保存されませんでした。確認セッションで封をした言葉は、担当者の方だけが変えられます。変えたいときは、担当者の方にお伝えください。" : "保存されませんでした。確認セッションで封をした言葉です。もう一度「直す」を開き、変更の理由を書いてから確定してください。"}</span>
      <button type="button" className="btn-text text-xs" onClick={() => setShow(false)}>閉じる</button>
    </div>
  );
}
