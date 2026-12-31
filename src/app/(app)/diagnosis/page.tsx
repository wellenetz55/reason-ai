import { requireCustomer } from "@/lib/session";
import { recordDiagnosisView } from "./actions";
import { DiagnosisView } from "@/components/DiagnosisView";
import { loadKickoff } from "@/server/kickoff";

export default async function DiagnosisPage({ searchParams }: PageProps<"/diagnosis">) {
  const sp = await searchParams;
  const { supabase, company } = await requireCustomer();
  const { data: d, error } = await supabase.from("diagnosis_results").select("company_id, one_liner_before, seeds, brakes, fit_reasons, competitor, candidate_dates, operator_note, chosen_date, chosen_at, published_at, expires_at, updated_at, summary, risk_line").eq("company_id", company.id).maybeSingle();
  // 読めなかっただけのときに「まだ公開されていません」と出さない（読み込み直しの画面 error.tsx を出す）
  if (error) throw new Error("diagnosis_results.select failed: " + error.code);
  if (!d) {
    return (
      <div>
        <h1 className="serif text-[28px] leading-tight">適合診断の結果</h1>
        <p className="text-sm text-ink-2 mt-3">まだ公開されていません。ベレネッツからの案内をお待ちください。</p>
      </div>
    );
  }
  const [kickoff] = await Promise.all([loadKickoff(company.id), recordDiagnosisView()]);
  // 「申し込む」を押したが受け付けられなかったとき（?apply=failed）だけ、申込の欄に知らせを出す。文は固定（URLの文字は出さない）
  return <DiagnosisView company={company} d={d} kickoff={kickoff} applyFailed={sp.apply === "failed"} />;
}
