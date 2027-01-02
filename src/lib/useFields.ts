"use client";
import { useState } from "react";
import { nl } from "@/lib/limits";

type Vals = Record<string, string>;
const same = (a: string, b: string) => nl(a).trim() === nl(b).trim();

/**
 * 保存されている内容（now）を直すフォームの欄。欄の文と、その元になった文（base）を、欄ごとに持つ。
 * 別の画面で内容が変わって画面が描き直されたとき、手を付けていない欄は新しい内容に入れ替え、書きかけの欄はそのまま残す。
 * base は seen_◯◯ として送り、サーバで fateOf（lib/editBase.ts）を使って、古い内容で上書きしないかを確かめる
 */
export function useFields<T extends Vals>(now: T) {
  const [st, setSt] = useState({ vals: now as Vals, base: now as Vals, now: now as Vals });
  if (Object.keys(now).some((k) => now[k] !== st.now[k])) {
    const vals = { ...st.vals }, base = { ...st.base };
    for (const k of Object.keys(now)) {
      if (same(vals[k], base[k])) vals[k] = base[k] = now[k];
      else if (same(vals[k], now[k])) base[k] = now[k]; // 自分の保存が反映された（または、別の画面で同じ文になった）
    }
    setSt({ vals, base, now });
  }
  return {
    vals: st.vals as T,
    base: st.base as T,
    set: (k: keyof T & string, v: string) => setSt((s) => ({ ...s, vals: { ...s.vals, [k]: v } })),
    /** 保存できたとき：書き換えて送った欄の元の文を、送った文にする（待つ間に続きを書いた欄は、書いた文を残す） */
    saved: (sent: Vals) => setSt((s) => {
      const base = { ...s.base };
      for (const k of Object.keys(sent)) if (!same(s.vals[k], base[k])) base[k] = sent[k];
      return { ...s, base };
    }),
    /** 別の画面で変わっていて保存しなかったとき：いまの文を元の文にする（もう一度押すと、欄の内容で保存できる）。手を付けていない欄は、いまの文に入れ替える */
    moved: (cur: Vals) => setSt((s) => {
      const vals = { ...s.vals };
      for (const k of Object.keys(cur)) if (same(vals[k], s.base[k])) vals[k] = cur[k];
      return { ...s, vals, base: { ...s.base, ...cur } };
    }),
  };
}
