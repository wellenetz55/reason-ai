import "server-only";

/** 保存できない文字（NUL・絵文字の半分だけの文字）を落とす。1つでも混ざっていると、データベースがその文を丸ごと受け付けないため */
export const storable = (s: string) => s.split("\0").join("").replace(/\p{Surrogate}/gu, "");

const decodeAs = (buf: Buffer, label: string): string | null => {
  try { return new TextDecoder(label).decode(buf); } catch { return null; } // 知らない文字コードの名前
};

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
/** 読めない字（�）の数 */
const broken = (s: string) => count(s, /\uFFFD/g);
/** 半角カナの数 */
const halfKana = (s: string) => count(s, /[\uFF61-\uFF9F]/g);

/**
 * バイト列を文字にする。UTF-8 として（ほぼ）正しければ UTF-8。違えば Shift_JIS と EUC-JP のうち、読めない字が少ないほうを使う。
 * 名乗っている文字コード（declared）は実際と違うページもあるので、読めない字の数が同じときの決め手にだけ使う。
 */
export function decodeText(buf: Buffer, declared: string[] = []): string {
  // Windows の「Unicode」形式（UTF-16）。先頭の印で分かる
  if (buf[0] === 0xff && buf[1] === 0xfe) return decodeAs(buf, "utf-16le") ?? "";
  if (buf[0] === 0xfe && buf[1] === 0xff) return decodeAs(buf, "utf-16be") ?? "";
  const names = declared.map((d) => d.trim().toLowerCase()).filter(Boolean);
  // ISO-2022-JP は英数字だけで書かれ、UTF-8 としても正しく見えるので、名乗っているときだけ先に見る
  if (names.includes("iso-2022-jp")) { const t = decodeAs(buf, "iso-2022-jp"); if (t && buf.includes(0x1b)) return t; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { /* UTF-8 ではない（または一部が壊れている） */ }
  // 途中で切れた・一部だけ壊れた UTF-8（正しく読めた日本語などの字のほうがずっと多い）
  const utf8 = decodeAs(buf, "utf-8") ?? "";
  if (broken(utf8) * 3 <= count(utf8, /[\u0800-\uFFFC]/g)) return utf8;
  const sjis = decodeAs(buf, "shift_jis"), euc = decodeAs(buf, "euc-jp");
  if (sjis === null || euc === null) return sjis ?? euc ?? utf8;
  // 欧文のページ（名乗りが欧文で、日本語として読んでもかなが1字も出ない）
  if (names.length && names.every((n) => /^(iso-8859-1|windows-1252|utf-8)$/.test(n)) && names.some((n) => n !== "utf-8") && !/[\u3041-\u30FA]/.test(sjis) && !/[\u3041-\u30FA]/.test(euc)) return decodeAs(buf, "windows-1252") ?? utf8;
  const diff = broken(sjis) - broken(euc);
  if (diff !== 0) return diff < 0 ? sjis : euc;
  if (names.some((n) => /euc/.test(n))) return euc;
  // 名乗りが無い（または EUC-JP でない）とき：EUC-JP の文を Shift_JIS として読むと半角カナだらけになる。ひらがなのある文になるときだけ EUC-JP とみなす（半角カナの多い Shift_JIS の表を取り違えないように）
  return halfKana(sjis) > halfKana(euc) && /[\u3041-\u3096]/.test(euc) ? euc : sjis;
}

/** HTML が名乗っている文字コード（通信の見出し → ページの先頭の meta の順） */
export function declaredCharsets(contentType: string, buf: Buffer): string[] {
  const re = /charset\s*=\s*["']?\s*([\w.:-]+)/i;
  const head = buf.subarray(0, 4096).toString("latin1");
  return [contentType.match(re)?.[1], head.match(re)?.[1] ?? head.match(/<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)/i)?.[1]].filter((x): x is string => !!x);
}
