import "server-only";
import { q } from "@/lib/limits";

/** 合計が total に収まるように、1件に渡せる長さの上限を決める（短い資料は全文、長い資料どうしは同じ長さ。登録が後の資料がまるごと落ちないように） */
export function shareLimit(lengths: number[], total: number): number {
  let left = Math.max(0, total);
  const sorted = [...lengths].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    const share = Math.floor(left / (sorted.length - i));
    if (sorted[i] > share) return share;
    left -= sorted[i];
  }
  return Infinity;
}

/** 会社の資料を1つの文につなぐときの区切り（fitText が資料ごとに分け直すための目印） */
const DOC_SEP = "\n----\n";

/** 会社の資料を、合計 max 字までの1つの文にする（短い資料は全文、長い資料どうしは同じ長さ。後に登録した資料や、資料の後ろのほうが黙って落ちないように） */
export function joinDocs(docs: { title: string; text: string }[], max: number): string {
  return fitText(docs.map((d) => `[${d.title}] ${d.text}`).join(DOC_SEP), max);
}

/** 資料1件に最低でも渡す長さ（資料が多いとき、どの資料も題名だけにならないように。入りきらない後ろの資料は落ちる） */
const DOC_MIN = 400;

/** 材料の1項目を max 字に収める。資料をつないだ文は、後ろから切らずに資料ごとに切る */
export function fitText(v: string, max: number): string {
  if (v.length <= max) return v;
  const parts = v.split(DOC_SEP);
  const limit = Math.max(DOC_MIN, shareLimit(parts.map((p) => p.length), max - DOC_SEP.length * (parts.length - 1)));
  return q(parts.map((p) => q(p, limit)).join(DOC_SEP), max);
}

/** 長くなりやすい元の記録（loadProfileContext の見出し）。それ以外は「御社の説明」の項目 */
const RAW = /^(資料の抜粋|適合診断の|競合（|面談の記録)/;

/**
 * 会社の材料（loadProfileContext）を、合計 max 字までの1つの文にする。
 * つないだ文の後ろを切ると、最後に並ぶ競合・面談の記録がまるごと落ちるので、短い見出しは全文、長い見出しどうしで残りを分け合う。
 * 「御社の説明」には先に6割まで（資料・記録が短ければ、その余りも）を充て、長い書き起こしに押されて切れないようにする。
 */
export function contextText(profile: Record<string, string>, max: number): string {
  const entries = Object.entries(profile);
  const room = Math.max(0, max - entries.reduce((a, [k]) => a + k.length + 4, 0)); // 4＝［］・空白・改行
  const own = entries.filter(([k]) => !RAW.test(k)).map(([, v]) => v.length);
  const raw = entries.filter(([k]) => RAW.test(k)).map(([, v]) => v.length);
  const sum = (a: number[], limit = Infinity) => a.reduce((t, n) => t + Math.min(n, limit), 0);
  const ownLimit = shareLimit(own, Math.max(Math.floor(room * 0.6), room - sum(raw)));
  const rawLimit = shareLimit(raw, room - sum(own, ownLimit));
  return entries.map(([k, v]) => `[${k}] ${RAW.test(k) ? fitText(v, rawLimit) : q(v, ownLimit)}`).join("\n");
}
