import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";

/** 送信中の表示（PendingBar）を終わらせる合図。画面の描き直しが来ないまま終わったとき（通信が切れたなど）に使う */
export const BUSY_END = "ra:busy-end";
export const endBusy = () => document.dispatchEvent(new Event(BUSY_END));

const STALE = "アプリが新しくなったため、この画面からは送れませんでした。書いた文があれば写してから、画面を読み込み直して、もう一度お試しください。";
const LOST = "通信が途切れたか、処理が途中で止まったため、結果を受け取れませんでした。通信を確かめて画面を読み込み直すと、反映されたかどうかが分かります（書いた文があれば、先に写しておいてください）。";

/**
 * 画面側のフォームからサーバ処理を呼ぶときは、これを通す。
 * 通信が切れた・サーバが止まった・古い画面から送ったとき、そのままだと画面全体がエラー表示に置きかわり、書いた文が消える。
 * 例外を「できなかった理由」に変えて返し、欄を残す。別の画面へ送る合図（redirect）はそのまま通す。
 */
export async function callAction<T extends { ok: boolean; error?: string }>(run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    const r = await run();
    if (r && !r.ok) endBusy(); // できなかったときは画面が描き直されないこともあるので、送信中の表示をここで戻す
    return r;
  } catch (e) {
    unstable_rethrow(e);
    console.error("callAction", e);
    endBusy();
    return { ok: false, error: unstable_isUnrecognizedActionError(e) ? STALE : LOST };
  }
}
