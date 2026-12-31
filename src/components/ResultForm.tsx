"use client";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { callAction } from "@/lib/callAction";

// いま知らせている文。押したボタンや組そのものは、画面の描き直しで一覧から消えることがあるので、フォームの外（画面の下）に出す
let current: string | null = null;
const listeners = new Set<() => void>();
const set = (text: string | null) => { current = text; listeners.forEach((f) => f()); };
/** ResultForm でないフォームから、画面の下に知らせるとき（書いた文ごと編集欄が一覧から消える場合など）。null で前の知らせを消す */
export const showResultNotice = (text: string | null) => set(text);
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/**
 * ボタン1つの操作（決定・保留・採用など）のフォーム。できなかったとき（結果に error があるとき）だけ、画面の下に理由を出す（ResultNotice）。
 * 押しても何も変わらず、黙って終わったように見えるのを防ぐ。できたときの表示は、画面の描き直しに任せる。
 * 送信のあとの欄の初期化は止める（できなかったとき、選んでいた値が初めの値に戻り、押し直すと違う値で送られるため）
 */
export function ResultForm({ action, className, adminOnly = false, children }: {
  action: (fd: FormData) => Promise<{ ok: boolean; error?: string }>; className?: string; adminOnly?: boolean; children: ReactNode;
}) {
  return (
    <form action={async (fd) => { 
      set(null);
      const from = window.location.pathname;
      const res = await callAction(() => action(fd));
      // 待つ間に別の画面へ移っていたら、前の画面の知らせは出さない
      if (res && !res.ok && res.error && window.location.pathname === from) set(res.error);
    }} onReset={(e) => e.preventDefault()} className={className} {...(adminOnly ? { "data-admin-only": true } : {})}>
      {children}
    </form>
  );
}

/** ResultForm の「できなかった理由」を出す場所。画面の外枠に1つだけ置く。次の操作か、別の画面へ移ると消える */
export function ResultNotice() {
  const text = useSyncExternalStore(subscribe, () => current, () => null);
  const path = usePathname();
  useEffect(() => () => set(null), [path]);
  if (!text) return null;
  return (
    <div role="alert" className="fixed inset-x-0 bottom-4 z-50 mx-auto w-fit max-w-[92vw] sm:max-w-[40em] flex items-start gap-3 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[14px] text-ink leading-relaxed shadow-md">
      <span className="max-h-[40vh] overflow-y-auto whitespace-pre-line break-words">{text}</span>
      <button type="button" className="btn-text shrink-0 text-xs" onClick={() => set(null)}>閉じる</button>
    </div>
  );
}
