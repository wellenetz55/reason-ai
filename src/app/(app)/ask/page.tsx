import { requireCustomer } from "@/lib/session";
import { askOperator } from "./actions";
import { readFlash } from "@/server/flash";
import { ClearQuery } from "@/components/ClearQuery";

const fmt = (iso: string) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function AskPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { supabase, company, user } = await requireCustomer();
  const error = (await searchParams)?.error === "1" ? await readFlash("ask") : null;
  const { data: qs } = await supabase.from("questions_to_operator").select("*").eq("company_id", company.id).order("created_at", { ascending: false });
  return (
    <div>
      <ClearQuery keys={["error"]} />
      <h1 className="serif text-[28px] leading-tight">ベレネッツに質問を残す</h1>
      <p className="text-ink-2 text-sm mt-2 max-w-[40em]">迷ったところ、判断に困ったところを書いてください。次の面談か、それより前にベレネッツブランディングチームがご返答いたします。</p>
      {error && <p role="alert" className="mt-4 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm max-w-[40em]">{error}</p>}
      <form action={askOperator} data-keep className="mt-8 max-w-[40em] space-y-3">
        <textarea name="body" required rows={4} maxLength={5000} className="w-full border-b hairline py-2 text-sm" placeholder="例：STEP 1 の12番の組と18番の組は、同じことを言っている気がします。どちらを残すべきですか。" />
        <p className="text-[11px] text-ink-3">5000字まで</p>
        <button className="btn-primary" type="submit">質問を残す</button>
      </form>
      <ul className="mt-10 space-y-6 max-w-[40em]">
        {(qs ?? []).map((q) => (
          <li key={q.id} className="text-sm">
            <div className="rounded-[var(--radius)] bg-paper-2 px-5 py-4">
              {/* 一覧には会社の全員の質問が出る。自分が書いたものだけ「あなたの質問」と出す（ベレネッツの閲覧モードでも「あなたの」と出さない） */}
              <p className="text-[11px] text-ink-3">{q.created_by === user.id ? "あなたの質問" : "御社からの質問"} · <span className="num">{fmt(q.created_at)}</span></p>
              <p className="whitespace-pre-line mt-1.5">{q.body}</p>
            </div>
            {q.answered_body ? (
              <div className="ml-6 mt-2 rounded-[var(--radius)] bg-navy-soft px-5 py-4 border-l-2 border-navy">
                <p className="text-[11px] font-semibold text-navy">ベレネッツからの返事 · <span className="num font-normal">{q.answered_at ? fmt(q.answered_at) : ""}</span></p>
                <p className="whitespace-pre-line mt-1.5">{q.answered_body}</p>
              </div>
            ) : (
              <p className="ml-6 mt-2 text-[12px] text-warm">返事待ち。次の面談か、それより前にベレネッツブランディングチームがご返答いたします。</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
