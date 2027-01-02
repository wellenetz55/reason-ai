"use client";
import { updateHomework } from "@/app/(admin)/admin/[companyId]/homework-actions";
import { useFields } from "@/lib/useFields";
import { ResultForm } from "@/components/ResultForm";

const KEYS = ["title", "why", "ask_whom_hint", "due_at", "priority"] as const;
type Hw = Record<(typeof KEYS)[number], string>;

/** 会社ページの、未回答の宿題を直す欄。別の画面で直された内容を、開いたままの古い欄の内容で上書きしない。できなかったときは書いた文を残す */
export function HomeworkEdit({ id, companyId, now }: { id: string; companyId: string; now: Hw }) {
  const f = useFields<Hw>(now);
  return (
    <ResultForm className="mt-2 grid gap-2 max-w-[44em]" action={async (fd) => {
      const sent = Object.fromEntries(KEYS.map((k) => [k, String(fd.get(k) ?? "")]));
      const res = await updateHomework(fd);
      if (res.ok) f.saved(sent); else if (res.now) f.moved(res.now);
      return res;
    }}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="company_id" value={companyId} />
      {KEYS.map((k) => <input key={k} type="hidden" name={`seen_${k}`} value={f.base[k]} />)}
      <input name="title" required value={f.vals.title} onChange={(e) => f.set("title", e.target.value)} className="border-b hairline py-1" />
      <input name="why" value={f.vals.why} onChange={(e) => f.set("why", e.target.value)} placeholder="効く場所（任意）" className="border-b hairline py-1" />
      <input name="ask_whom_hint" value={f.vals.ask_whom_hint} onChange={(e) => f.set("ask_whom_hint", e.target.value)} placeholder="誰に聞くか（任意）" className="border-b hairline py-1" />
      <div className="flex flex-wrap gap-4 items-center">
        <input type="date" name="due_at" value={f.vals.due_at} onChange={(e) => f.set("due_at", e.target.value)} className="border-b hairline py-1 num" />
        <select name="priority" value={f.vals.priority} onChange={(e) => f.set("priority", e.target.value)} className="border-b hairline py-1">
          <option value="3">★★★</option><option value="2">★★</option><option value="1">★</option>
        </select>
        <button className="btn-text" type="submit">保存</button>
      </div>
    </ResultForm>
  );
}
