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
  return entries.map(([k, v]) => `[${k}] ${q(v, RAW.test(k) ? rawLimit : ownLimit)}`).join("\n");
}
