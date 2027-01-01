"use client";
import { useEffect, useRef, type TextareaHTMLAttributes } from "react";

/** 中身の全文が見える高さにする（閉じた枠の中など、測れないときは rows の高さに任せる） */
function fitHeight(el: HTMLTextAreaElement | null, multiline: boolean) {
  if (!el) return;
  const y = window.scrollY; // 測るために一瞬縮めると、画面の下のほうでは表示位置がずれるので、元に戻す
  el.style.height = multiline ? "auto" : "0px";
  const h = el.scrollHeight;
  el.style.height = h ? h + "px" : "";
  if (window.scrollY !== y) window.scrollTo(0, y);
}

/**
 * 1行の入力欄の見た目で、文が長くなると折り返して全文が見える textarea（Enter で改行も送信もしない。日本語の変換の Enter はそのまま通す）。
 * multiline：「直す」など、改行もできる欄。rows の高さから始まり、文が長ければ全文が見える高さまで伸びる（スマホでは欄をつまんで広げられないため）
 */
export function GrowText({ multiline = false, rows = 1, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { multiline?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => fitHeight(ref.current, multiline);
  useEffect(() => {
    const fit = () => fitHeight(ref.current, multiline);
    fit();
    // フォームが空に戻ったとき（足せたあと）は、高さも1行に戻す。reset の合図は値が戻る前に来るので、一呼吸おく
    const form = ref.current?.form;
    const onReset = () => { setTimeout(fit, 0); };
    form?.addEventListener("reset", onReset);
    // 幅が変わったら測り直す（スマホの向きを変えたとき。閉じた枠の中にある欄は高さを測れないので、枠を開いて見えたときも）
    let width = -1;
    const ro = new ResizeObserver(() => { const w = ref.current?.clientWidth ?? 0; if (w !== width) { width = w; fit(); } });
    if (ref.current) ro.observe(ref.current);
    return () => { form?.removeEventListener("reset", onReset); ro.disconnect(); };
  }, [multiline]);
  // 打つ以外で中身が変わったとき（別の画面で直された文に入れ替わったなど）も測り直す
  useEffect(() => { fit(); });
  return (
    <textarea
      {...props}
      ref={ref}
      rows={rows}
      onInput={(e) => { fit(); props.onInput?.(e); }}
      onKeyDown={(e) => { if (!multiline && e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); props.onKeyDown?.(e); }}
      className={(props.className ?? "") + " resize-none overflow-hidden leading-relaxed"}
    />
  );
}
