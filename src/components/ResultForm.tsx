"use client";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { callAction } from "@/lib/callAction";

// いま知らせている文。押したボタンや組そのものは、画面の描き直しで一覧から消えることがあるので、フォームの外（画面の下）に出す
let current: string | null = null;
const listeners = new Set<() => void>();
const set = (text: string | null) => { current = text; listeners.forEach((f) => f()); };
/** ResultForm でないフォームから、画面の下に知らせるとき（書いた文ごと編集欄が一覧から消える場合など）。null で前の知らせを消す */
export const showResultNotice = (text: string | null) => set(text);
// 画面の描き直しで欄ごと消えた、書きかけの文。次の操作では消さず、「閉じる」か、別の画面へ移るまで出しておく
let lost: string | null = null;
const setLost = (text: string | null) => { lost = text; listeners.forEach((f) => f()); };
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

/**
 * 編集欄（form）の中に置く。送る・「やめる」（data-cancel を付けたボタン）でなく、画面の描き直しで欄ごと消えたとき（その組が別の画面で決められた・外されたなど）、
 * 書きかけの文を画面の下に出す。rev は保存に失敗するたびに変わる数（送ったあと、また編集中に戻ったと分かるように）
 */
export function LostText({ text, rev }: { text: string; rev: number }) {
  const at = useRef<HTMLSpanElement>(null);
  const first = useRef(text); // 開いたときの文（別の画面から戻ると effect だけが走り直すので、effect の中では取らない）
  const now = useRef(text);
  const leaving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { now.current = text; });
  useEffect(() => { leaving.current = false; }, [rev]);
  useEffect(() => {
    clearTimeout(timer.current); // 欄が消えたのではなく、effect が付け直されただけのときは出さない
    const form = at.current?.closest("form");
    const opened = first.current;
    const from = window.location.pathname;
    const onSubmit = () => { leaving.current = true; };
    const onClick = (e: Event) => { if ((e.target as Element).closest("[data-cancel]")) leaving.current = true; };
    form?.addEventListener("submit", onSubmit);
    form?.addEventListener("click", onClick);
    return () => {
      form?.removeEventListener("submit", onSubmit);
      form?.removeEventListener("click", onClick);
      const t = now.current;
      if (leaving.current || t === opened) return;
      // 別の画面へ移ったときは出さない
      timer.current = setTimeout(() => { if (window.location.pathname === from) setLost(lost ? `${lost}\n${t}` : t); }, 0);
    };
  }, []);
  return <span ref={at} hidden />;
}

/** ResultForm の「できなかった理由」を出す場所。画面の外枠に1つだけ置く。次の操作か、別の画面へ移ると消える */
export function ResultNotice() {
  const text = useSyncExternalStore(subscribe, () => current, () => null);
  const left = useSyncExternalStore(subscribe, () => lost, () => null);
  const path = usePathname();
  useEffect(() => () => { set(null); setLost(null); }, [path]);
  if (!text && !left) return null;
  return (
    <div role="alert" className="fixed inset-x-0 bottom-4 z-50 mx-auto w-fit max-w-[92vw] sm:max-w-[40em] flex items-start gap-3 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[14px] text-ink leading-relaxed shadow-md">
      <span className="max-h-[40vh] overflow-y-auto whitespace-pre-line break-words">{text}{left && <span className={`block ${text ? "mt-3" : ""}`}>画面が新しい内容に変わり、書きかけの欄が閉じました。次の文は保存していません（必要なら写しておいてください）。{"\n"}{left}</span>}</span>
      <button type="button" className="btn-text shrink-0 text-xs" onClick={() => { set(null); setLost(null); }}>閉じる</button>
    </div>
  );
}
