import { BLANK_SPLIT } from "@/lib/vague";

/** 文の中の空欄（【要：実数】など、AIが分からず御社に入れてもらう場所）を目立たせて出す */
export function Blanks({ text }: { text: string }) {
  return <>{text.split(BLANK_SPLIT).map((p, i) => (i % 2 === 1 ? <mark key={i} className="bg-warm-soft text-warm font-semibold px-0.5 rounded-sm">{p}</mark> : <span key={i}>{p}</span>))}</>;
}
