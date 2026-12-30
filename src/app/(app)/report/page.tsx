import { requireCustomer } from "@/lib/session";
import { sendErrorReport } from "./actions";
import { ClientEnv } from "@/components/ClientEnv";
import { ScreenshotInput } from "@/components/ScreenshotInput";
import { readFlash } from "@/server/flash";
import { ClearQuery } from "@/components/ClearQuery";

const fmt = (iso: string) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function ReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { supabase, company } = await requireCustomer();
  const notice = (await searchParams)?.error === "1" ? await readFlash("report") : null;
  const { data: reports } = await supabase.from("error_reports").select("id, body, page, created_at, resolved_at, resolved_note, screenshot_path").eq("company_id", company.id).order("created_at", { ascending: false }).limit(20);
  return (
    <div>
      <ClearQuery keys={["error"]} />
      <h1 className="serif text-[28px] leading-tight">エラーレポート</h1>
      <p className="text-ink-2 text-sm mt-2 max-w-[40em]">画面が動かない、表示がおかしい、エラーメッセージが出た、などをお知らせください。ベレネッツが確認して直します。</p>
      {notice && <p role="alert" className="mt-4 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm max-w-[40em]">{notice}</p>}

      <form action={sendErrorReport} data-keep className="mt-8 max-w-[40em] space-y-4">
        <ClientEnv />
        <label className="block">
          <span className="text-xs text-ink-2">何が起きましたか（エラーメッセージがあれば、そのまま貼ってください）</span>
          <textarea name="body" required rows={6} maxLength={5000} className="block w-full border-b hairline py-2 text-sm mt-1" placeholder="例：STEP 1 で「1組足す」を押しても何も起きません。画面上部に「Something went wrong」と出ました。" />
          <span className="block text-[11px] text-ink-3 mt-1">5000字まで</span>
        </label>
        <label className="block">
          <span className="text-xs text-ink-2">スクリーンショット（任意・大きい画像は送る前に自動で縮小します）</span>
          <ScreenshotInput name="screenshot" />
        </label>
        <button className="btn-primary" type="submit">ベレネッツに送る</button>
      </form>

      {reports?.length ? (
        <section className="mt-12 max-w-[40em]">
          <h2 className="text-sm text-ink-2">送信したレポート</h2>
          <ul className="mt-2 divide-y divide-hair text-sm">
            {reports.map((r) => (
              <li key={r.id} className="py-3">
                <p className="whitespace-pre-line">{r.body}</p>
                <p className="text-[11px] text-ink-3 mt-1 num">{fmt(r.created_at)}{r.page ? ` · ${r.page}` : ""}{r.screenshot_path ? " · スクリーンショットあり" : ""}</p>
                {r.resolved_at ? (
                  <p className="text-[12px] text-fact mt-1">対応済み{r.resolved_note ? `：${r.resolved_note}` : ""}</p>
                ) : (
                  <p className="text-[12px] text-ink-3 mt-1">確認中</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
