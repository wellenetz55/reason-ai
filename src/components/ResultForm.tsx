"use client";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { callAction, endBusy } from "@/lib/callAction";

// いま知らせている文。押したボタンや組そのものは、画面の描き直しで一覧から消えることがあるので、フォームの外（画面の下）に出す
let current: string | null = null;
// できたことの知らせ（押した組が一覧から消え、次の組が同じ場所に入る画面で、何が起きたかを伝える）。しばらくすると自分で消える
let doneText: string | null = null;
let doneTimer: ReturnType<typeof setTimeout> | undefined;
const DONE_MS = 8000;
const listeners = new Set<() => void>();
const set = (text: string | null) => { current = text; clearTimeout(doneTimer); doneText = null; listeners.forEach((f) => f()); };
/** できたことを画面の下に知らせる。出ている「できなかった理由」は消さない（待つ間に押した別の組の成功で、先の組の理由や書いた文が消えないように） */
export const showDoneNotice = (text: string) => {
  clearTimeout(doneTimer);
  doneText = text;
  doneTimer = setTimeout(() => { doneText = null; listeners.forEach((f) => f()); }, DONE_MS);
  listeners.forEach((f) => f());
};
/** ResultForm でないフォームから、画面の下に知らせるとき（書いた文ごと編集欄が一覧から消える場合など）。null で前の知らせを消す */
export const showResultNotice = (text: string | null) => set(text);
// 画面の描き直しで欄ごと消えた、書きかけの文。次の操作では消さず、「閉じる」か、別の画面へ移るまで出しておく
let lost: string | null = null;
const setLost = (text: string | null) => { lost = text; listeners.forEach((f) => f()); };
/** 編集欄ごと一覧から消える答えの、保存できなかった文を出す（ほかの操作をしても、「閉じる」か、別の画面へ移るまで残す） */
export const keepLostText = (text: string) => setLost(lost ? `${lost}\n${text}` : text);
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/**
 * ボタン1つの操作（決定・保留・採用など）のフォーム。できなかったとき（結果に error があるとき）だけ、画面の下に理由を出す（ResultNotice）。
 * 押しても何も変わらず、黙って終わったように見えるのを防ぐ。できたときの表示は、画面の描き直しに任せる。
 * 押した組が一覧から消える操作では、done に「できたこと」の文を渡す（画面の下に少しのあいだ出す）。
 * 送信のあとの欄の初期化は止める（できなかったとき、選んでいた値が初めの値に戻り、押し直すと違う値で送られるため）
 */
export function ResultForm({ action, className, adminOnly = false, done, busyTimeout, children }: {
  action: (fd: FormData) => Promise<{ ok: boolean; error?: string; /** 押す前には決まらない「できたこと」の文（done より優先） */ done?: string }>; className?: string; adminOnly?: boolean; done?: string; /** 待つ時間が長い処理（ミリ秒。PendingBar） */ busyTimeout?: number; children: ReactNode;
}) {
  return (
    <form data-busy-timeout={busyTimeout} action={async (fd) => { 
      set(null);
      const from = window.location.pathname;
      const res = await callAction(() => action(fd));
      if (res && !res.ok) endBusy(); // できなかったときは画面が描き直されないこともあるので、送信中の表示をここで戻す
      // 待つ間に別の画面へ移っていたら、前の画面の知らせは出さない
      if (!res || window.location.pathname !== from) return;
      if (!res.ok) { if (res.error) set(res.error); } else { const text = ("done" in res && res.done) || done; if (text) showDoneNotice(text); }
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
      timer.current = setTimeout(() => { if (window.location.pathname === from) keepLostText(t); }, 0);
    };
  }, []);
  return <span ref={at} hidden />;
}

/** ResultForm の「できなかった理由」と「できたこと」を出す場所。画面の外枠に1つだけ置く。次の操作か、別の画面へ移ると消える */
export function ResultNotice() {
  const text = useSyncExternalStore(subscribe, () => current, () => null);
  const left = useSyncExternalStore(subscribe, () => lost, () => null);
  const ok = useSyncExternalStore(subscribe, () => doneText, () => null);
  const path = usePathname();
  useEffect(() => () => { set(null); setLost(null); }, [path]);
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 mx-auto w-fit max-w-[92vw] sm:max-w-[40em] flex flex-col items-center gap-2 pointer-events-none print:hidden">
      {/* 読み上げに伝わるよう、できたことの枠は中身が無いときも置いておく */}
      <div role="status" className={ok ? "flex items-start gap-3 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-4 py-3 text-[14px] text-ink leading-relaxed shadow-md pointer-events-auto" : "sr-only"}>
        {ok && <><span className="break-words">{ok}</span><button type="button" className="btn-text shrink-0 text-xs" onClick={() => { doneText = null; listeners.forEach((f) => f()); }}>閉じる</button></>}
      </div>
      {(text || left) && (
        <div role="alert" className="flex items-start gap-3 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[14px] text-ink leading-relaxed shadow-md pointer-events-auto">
          <span className="max-h-[40vh] overflow-y-auto whitespace-pre-line break-words">{text}{left && <span className={`block ${text ? "mt-3" : ""}`}>画面が新しい内容に変わり、書きかけの欄が閉じました。次の文は保存していません（必要なら写しておいてください）。{"\n"}{left}</span>}</span>
          <button type="button" className="btn-text shrink-0 text-xs" onClick={() => { set(null); setLost(null); }}>閉じる</button>
        </div>
      )}
    </div>
  );
}
