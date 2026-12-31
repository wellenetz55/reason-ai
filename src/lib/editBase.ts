import { MAX, cut, nl } from "@/lib/limits";

/**
 * 「直す」を開いたときの文（base）から、保存されている文（now）が変わっていたか。
 * 変わっていたら、開いた時点の古い文で上書きしないよう、保存せずに知らせる（AIの下書きが付いた・別の画面で直した場合）。
 * 送られた文（after）が、いまの文と同じなら問題にしない。base が無い（更新前の画面から届いた）ときは確かめない。
 */
export function movedUnder(base: FormDataEntryValue | null, now: string | null | undefined, after: string): boolean {
  return base !== null && nl(String(base)) !== nl(now) && after !== cut(nl(now).trim(), MAX.value);
}
