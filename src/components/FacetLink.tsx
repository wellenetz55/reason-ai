"use client";
import Link, { useLinkStatus } from "next/link";
import type { ReactNode } from "react";

function Label({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return <span className={pending ? "opacity-50" : undefined}>{children}</span>;
}

/**
 * STEP 1 の面を選ぶボタン。ページを開き直さずに問いだけを替える（下の欄に書きかけた文と、一覧の「直す」の書きかけを消さないため。位置も動かさない）。
 * 切り替わるまでの間は、押したボタンの文字を薄くする
 */
export function FacetLink({ href, className, current, children }: { href: string; className?: string; current: boolean; children: ReactNode }) {
  return <Link href={href} scroll={false} prefetch={false} aria-current={current ? "true" : undefined} className={className}><Label>{children}</Label></Link>;
}
