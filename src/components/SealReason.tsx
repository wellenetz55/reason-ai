"use client";
import { useEffect, useRef, useState } from "react";

/**
 * 封をした言葉を直すときの「変更の理由」欄。封のある組・ブレーキの「直す」フォームの中に置く。
 * 理由が要るのは、封の対象の欄（data-sealed を付けた欄）を、保存されている文（data-seal-base）から変えたときだけ。
 * 同じ文のまま「決定」を押したときや、封の対象でない欄（当社しか・根拠の種類のチェックなど）だけを変えたときは、理由なしで送れる。
 * adminOnly：封をした言葉を担当者しか変えられない画面（STEP 4・5）。メンバーには理由の欄の代わりに、変えられないことを先に知らせる
 * optional：同じフォームに封の対象でない文の欄もあるとき。空のまま封の対象を変えると、サーバが保存せず合図を出す。
 */
export function SealReason({ label, optional = false, adminOnly = false }: { label?: string; optional?: boolean; adminOnly?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 「直す」の編集欄（optional でない方）では、書いた理由を state で持つ。保存できずに編集欄が開いたまま残ったとき、
  // 送信後のフォームの初期化で理由だけが消え、書き直しになるのを防ぐ（保存できたときは編集欄ごと閉じるので残らない）。
  // optional の欄（答え・点数のフォーム）は保存のあとも開いたままなので、これまでどおり送信後に空へ戻す
  const [reason, setReason] = useState("");
  useEffect(() => {
    const ta = ref.current;
    const form = ta?.form;
    if (!ta || !form || optional) return;
    // 見るのは、封の対象の欄（data-sealed）だけ。比べる相手は保存されている文（data-seal-base）。無ければ開いたときの値
    const norm = (v: string) => v.replace(/\r\n/g, "\n").trim();
    const fields = () => Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-sealed]"));
    const opened = new Map(fields().map((el) => [el, norm(el.value)]));
    const base = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => (el.dataset.sealBase !== undefined ? norm(el.dataset.sealBase) : opened.get(el) ?? "");
    // 「お待ちください」の表示（PendingBar・document で受ける）より先に止めるため、window で先に受ける
    const onSubmit = (e: Event) => {
      if (e.target !== form) return;
      if (adminOnly && form.closest("[data-member]")) return; // メンバーには欄が見えないので、ここでは止めない（サーバが理由つきで断る）
      // 空だった欄を埋めるのは変更ではない（サーバと同じ）。data-seal-empty-keeps の欄は、空にすると元の文のまま保存される
      const changed = fields().some((el) => base(el) !== "" && base(el) !== norm(el.value) && !(norm(el.value) === "" && el.dataset.sealEmptyKeeps !== undefined));
      if (!changed || ta.value.trim()) { ta.setCustomValidity(""); return; }
      e.preventDefault();
      e.stopImmediatePropagation();
      ta.setCustomValidity("変更の理由を書いてください");
      ta.reportValidity();
    };
    // 一度「理由が要る」と出たあと、封の欄を元に戻したら送れるように、フォームのどこかを変えたら合図を消す（送るときに改めて確かめる）
    const clear = () => ta.setCustomValidity("");
    form.addEventListener("input", clear);
    form.addEventListener("change", clear);
    window.addEventListener("submit", onSubmit, true);
    return () => { window.removeEventListener("submit", onSubmit, true); form.removeEventListener("input", clear); form.removeEventListener("change", clear); };
  }, [optional, adminOnly]);
  const field = (
    <label {...(adminOnly ? { "data-admin-only": true } : {})} className="block mt-2 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-3 py-2">
      <span className="text-[11px] font-semibold text-navy"><span aria-hidden="true">🔒 </span>{label ?? "確認セッションで封をした言葉です。"}変更の理由（文を変えるときは必須）</span>
      <textarea
        ref={ref}
        name="seal_reason" rows={2} maxLength={1000}
        {...(optional ? {} : { value: reason, onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setReason(e.target.value) })}
        className="mt-1 w-full border-b hairline py-1 text-[13px] bg-transparent"
        placeholder="例：お客様3社に聞いたところ、この言い方の方が伝わったため"
        onInput={(e) => e.currentTarget.setCustomValidity("")}
      />
      <span className="block text-[11px] text-ink-3 mt-0.5">理由と変更前後は、ベレネッツに記録として共有されます。</span>
    </label>
  );
  if (!adminOnly) return field;
  return (
    <>
      {field}
      <p data-member-only className="mt-2 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-3 py-2 text-[12px] text-ink-2 leading-relaxed"><span aria-hidden="true">🔒 </span>確認セッションで封をした言葉が入っています。封をした言葉を変えられるのは、担当者（主担当）の方だけです。変えたいときは、担当者の方にお伝えください。</p>
    </>
  );
}

/** 封の印（組・ブレーキの見出しに出す） */
export function SealBadge({ label }: { label: string }) {
  return <span className="inline-flex items-center gap-1 text-[11px] text-navy font-semibold whitespace-nowrap"><span aria-hidden="true">🔒</span> {label}で封<span className="sr-only">（確認セッションで確定した言葉です。直すときは理由を書いてください）</span></span>;
}
