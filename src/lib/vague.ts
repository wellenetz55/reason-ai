/**
 * 「どの会社でも言える語」の辞書（一般的な日本語の形容。メソッド資産ではない）。
 * 当たった語に印をつけるだけで、消すかどうかは顧客が決める。
 */
export const VAGUE_WORDS = [
  "高品質", "高い品質", "品質が高い", "安心", "安全", "信頼", "丁寧", "親身", "寄り添", "こだわり", "充実", "豊富", "しっかり",
  "きめ細か", "きめ細やか", "柔軟", "迅速", "スピーディ", "最適", "最高", "最良", "一流", "万全", "徹底", "真摯", "誠実",
  "お客様第一", "顧客第一", "満足", "快適", "心地よ", "上質", "本格", "プロフェッショナル", "経験豊富", "実績豊富", "ワンストップ",
  "トータル", "幅広", "さまざま", "様々", "各種", "多彩", "きちんと", "ちゃんと", "いつでも", "何でも", "なんでも",
];

import { PROMISE_ONLY } from "@/lib/because";

/**
 * 別の言葉の一部が、たまたま辞書の語と同じ並びになるもの（「赤ちゃんと」の「ちゃんと」、「2回以上質問」の「上質」、「不安全」の「安全」など）。印をつけない。
 * （この部品は画面側でも読み込む。古い iPhone で画面ごと動かなくなるので、後読み (?<!…) は使わない）
 */
const NOT_VAGUE = "(?:赤|お子|ばあ|じい|[婆爺父母兄姉娘坊嬢孫犬猫]|[わワ][んン]|にゃん|ニャン)ちゃんと|以上質問|不安心理|不安全|不満足|不誠実|統一流通|日本格(?:付|安|闘)|(?:保|治)安全般|最高齢";

export function findVague(text: string | null | undefined): string[] {
  if (!text) return [];
  const t = text.replace(new RegExp(NOT_VAGUE, "g"), "・");
  return [...VAGUE_WORDS, ...PROMISE_ONLY].filter((w) => t.includes(w));
}

/** 印をつける所で文を分ける。印をつけない言葉も1つのかたまりとして分けるので、その中の同じ並びには印がつかない */
export const vagueSplit = (words: string[]) => new RegExp(`(${NOT_VAGUE}|${words.join("|")})`, "g");

/**
 * 数字・固有名詞らしきものが含まれるか（簡易）。
 * 「年・社・分」などの単位は、数（漢数字・「数」・「半」）のすぐ後ろにあるときだけ数える。
 * 単位の字だけで数えると、「当社」「会社」「分かりやすい」「条件」まで数字・固有名詞ありになり、数字の無い組に印がつかない。
 * （この部品は画面側でも読み込む。古い iPhone で画面ごと動かなくなるので、後読み (?<!…) は使わない）
 */
const KANJI_NUM = "〇一二三四五六七八九十百千万億数半";
const CONCRETE = new RegExp(`[0-9０-９]|[A-Za-zＡ-Ｚａ-ｚ]{3,}|[％%㎡]|[${KANJI_NUM}](?:周|[カヵかケヶ箇]|余)?(?:年|回|件|名|社|分|時間|円|km|kg|m²)|元年|名古屋|大分(?:の|県|市)`);
/** 「一社一社に」「1件1件を」は「それぞれ」の意味で、数ではない（「二十一社一社ずつ」のように、前に数が続くときと、「月1回」の形は数） */
const EACH = new RegExp(`([${KANJI_NUM}0-9０-９月週年日]?)([一1１])(社|件|名|回|年|分|時間)\\2\\3`, "g");
/** 「十分な説明」「不十分」の「十分」は数ではない（「三十分」「十分以内」は数） */
const ENOUGH = new RegExp(`([${KANJI_NUM}]?)十分(?!以内|間(?!に合)|前(?!もって)|後|ほど|おき|ごと)`, "g");
export function hasConcrete(text: string | null | undefined): boolean {
  return !!text && CONCRETE.test(text.replace(EACH, (m, n: string) => (n ? m : "・")).replace(ENOUGH, (m, n: string) => (n ? m : "・")));
}

/** AIの言い直し案に残る空欄（【要：実数】など）。材料に無い数字・名前をAIが作らず、御社に入れてもらう場所 */
const BLANK = "【要[^】]*】";
export const BLANK_SPLIT = new RegExp(`(${BLANK})`);
export const findBlank = (...texts: (string | null | undefined)[]): string | null => {
  for (const t of texts) { const m = t?.match(BLANK_SPLIT); if (m) return m[0]; }
  return null;
};
