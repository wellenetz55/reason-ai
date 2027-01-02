"use client";
import { createContext, useContext, type ReactNode } from "react";
import { saveOperatorScore } from "@/app/(admin)/admin/[companyId]/litmus/actions";
import { useFields } from "@/lib/useFields";
import { ResultForm } from "@/components/ResultForm";

type Vals = Record<string, string>;
const Fields = createContext<{ vals: Vals; set: (k: string, v: string) => void } | null>(null);
const CLS = "border-b hairline py-1 bg-transparent";

/**
 * ベレネッツの採点（1組ぶん）のフォーム。欄は、下の ScoreText・ScoreSelect などを子として置く（name は now のキーと同じにする）。
 * 別の画面で保存された点・仮順位を、開いたままの古い欄の内容で上書きしない。できなかったときは、選んだ値と書いた文を残す
 */
export function ScoreForm({ companyId, rowId, now, className, children }: { companyId: string; rowId: string; /** いま保存されている内容 */ now: Vals; className?: string; children: ReactNode }) {
  const f = useFields<Vals>(now);
  const keys = Object.keys(now);
  return (
    <ResultForm className={className} action={async (fd) => {
      const sent = Object.fromEntries(keys.map((k) => [k, String(fd.get(k) ?? "")]));
      const res = await saveOperatorScore(fd);
      if (res.ok) f.saved(sent); else if (res.now) f.moved(res.now);
      return res;
    }}>
      <input type="hidden" name="company_id" value={companyId} />
      <input type="hidden" name="row_id" value={rowId} />
      {keys.map((k) => <input key={k} type="hidden" name={`seen_${k}`} value={f.base[k]} />)}
      <Fields.Provider value={f}>{children}</Fields.Provider>
    </ResultForm>
  );
}

function useField(name: string) {
  const f = useContext(Fields)!;
  return { name, value: f.vals[name], onChange: (e: { target: { value: string } }) => f.set(name, e.target.value) };
}

export function ScoreText({ name, maxLength }: { name: string; maxLength: number }) {
  return <input {...useField(name)} maxLength={maxLength} className={`w-full ${CLS}`} />;
}
export function ScoreArea({ name, maxLength }: { name: string; maxLength: number }) {
  return <textarea {...useField(name)} rows={2} maxLength={maxLength} className={`w-full ${CLS}`} />;
}
export function ScoreRank({ name }: { name: string }) {
  return <input {...useField(name)} type="number" min={1} max={999} className={`${CLS} w-20 num`} />;
}
export function ScoreSelect({ name, options }: { name: string; options: { v: number; label: string }[] }) {
  return (
    <select {...useField(name)} className={CLS}>
      <option value="">—</option>
      {options.map((o) => <option key={o.v} value={String(o.v)}>{o.label}</option>)}
    </select>
  );
}
