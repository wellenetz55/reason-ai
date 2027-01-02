import { BLANK_SPLIT } from "@/lib/vague";

/** 文の中の空欄（【要：実数】など、AIが分からず御社に入れてもらう場所）を目立たせて出す */
export function Blanks({ text, split = BLANK_SPLIT }: { text: string; /** 空欄とみなす形（全体を1つの括弧で囲む） */ split?: RegExp }) {
  return <>{text.split(split).map((p, i) => (i % 2 === 1 ? <mark key={i} className="bg-warm-soft text-warm font-semibold px-0.5 rounded-sm">{p}</mark> : <span key={i}>{p}</span>))}</>;
}
