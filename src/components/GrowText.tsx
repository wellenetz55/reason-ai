"use client";
import { useEffect, useRef, type TextareaHTMLAttributes } from "react";

/** 1行の入力欄の見た目で、文が長くなると折り返して全文が見える textarea（Enter で改行も送信もしない。日本語の変換の Enter はそのまま通す） */
export function GrowText(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => { const el = ref.current; if (!el) return; el.style.height = "0px"; const h = el.scrollHeight; el.style.height = h ? h + "px" : ""; };
  useEffect(() => {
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
  }, []);
  return (
    <textarea
      {...props}
      ref={ref}
      rows={1}
      onInput={(e) => { fit(); props.onInput?.(e); }}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); props.onKeyDown?.(e); }}
      className={(props.className ?? "") + " resize-none overflow-hidden leading-relaxed"}
    />
  );
}
