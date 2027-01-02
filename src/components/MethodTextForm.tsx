"use client";
import type { ReactNode } from "react";
import { savePrompt, saveFixedText } from "@/app/(admin)/admin/method/actions";
import { useFields } from "@/lib/useFields";
import { ResultForm } from "@/components/ResultForm";

/** 「メソッド資産」の1つの文（AIへの指示文・固定文・問い）。別の画面で保存された文を、開いたままの古い文で上書きしない。できなかったときは書いた文を残す */
export function MethodTextForm({ kind, name, now, rows, className, placeholder, head, children }: { kind: "prompt" | "fixed"; /** 表のキー */ name: string; now: string; rows: number; className?: string; placeholder?: string; head: ReactNode; /** ボタン */ children: ReactNode }) {
  const f = useFields({ body: now });
  return (
    <ResultForm className={className} action={async (fd) => {
      const sent = { body: String(fd.get("body") ?? "") };
      const res = await (kind === "prompt" ? savePrompt(fd) : saveFixedText(fd));
      if (res.ok && fd.get("delete") === "1") { f.set("body", ""); f.moved({ body: "" }); } // 消したら欄も空にする
      else if (res.ok) f.saved(sent);
      else if (res.now !== undefined) f.moved({ body: res.now });
      return res;
    }}>
      <input type="hidden" name="key" value={name} />
      <input type="hidden" name="seen_body" value={f.base.body} />
      {head}
      <textarea name="body" value={f.vals.body} onChange={(e) => f.set("body", e.target.value)} rows={rows} required placeholder={placeholder} className="w-full border-b hairline py-2 text-sm font-mono leading-relaxed mt-2" />
      {children}
    </ResultForm>
  );
}
