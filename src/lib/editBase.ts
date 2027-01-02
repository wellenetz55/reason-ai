import { MAX, cut, nl } from "@/lib/limits";

/**
 * 「直す」を開いたときの文（base）から、保存されている文（now）が変わっていたか。
 * 変わっていたら、開いた時点の古い文で上書きしないよう、保存せずに知らせる（AIの下書きが付いた・別の画面で直した場合）。
 * 送られた文（after）が、いまの文と同じなら問題にしない。base が無い（更新前の画面から届いた）ときは確かめない。
 */
export function movedUnder(base: FormDataEntryValue | null, now: string | null | undefined, after: string): boolean {
  return base !== null && nl(String(base)) !== nl(now) && after !== cut(nl(now).trim(), MAX.value);
}

/** 画面で見ていた内容（shown）と、いま保存されている内容が違うか。shown が無い（更新前の画面から届いた）ときは確かめない */
export const unseen = (shown: FormDataEntryValue | null, now: string | null | undefined): boolean => shown !== null && nl(String(shown)) !== nl(now);

/** メンバーが「直す」を開き、何も書き換えずに保存を押したとき（保存すると、担当者の確定・承認が外れたり、AIの下書きが御社の文に変わったりするため、何も変えずに知らせる） */
export const NO_CHANGE = "何も書き換えられていないため、保存していません（確定・承認の状態も、そのままです）。直すところが無ければ「やめる」を押してください。";

/** STEP 3 のブレーキに付く、出所と根拠の印を1つの文字にまとめる（見ていた内容と、いまを比べるため） */
export const brakeMark = (source: string | null, tag: string | null) => `${source ?? ""}|${tag ?? "hypothesis"}`;

/** STEP 5 の「なぜなら」に付く、根拠の印・種類・「当社しか」を1つの文字にまとめる（開いたときと、いまを比べるため） */
export const markOf = (tag: string | null, type: string | null, only: boolean | null) => `${tag ?? "hypothesis"}|${type ?? ""}|${only ? 1 : 0}`;

/**
 * 1つの欄を保存してよいか。seen＝欄の元になった文（開いたときの文）、now＝いま保存されている文、after＝送られた文。
 * keep：手を付けていない（または、いまの文と同じ）ので書かない／write：書く／moved：書き換えたが、開いたあとに別の画面でも変わっていた。
 * seen が無い（更新前の画面から届いた）ときは確かめずに書く
 */
export function fateOf(seen: FormDataEntryValue | null, now: string | null | undefined, after: string): "keep" | "write" | "moved" {
  const t = (s: string | null | undefined) => nl(s).trim();
  if (seen === null) return "write";
  if (t(after) === t(String(seen)) || t(after) === t(now)) return "keep";
  return t(String(seen)) === t(now) ? "write" : "moved";
}
