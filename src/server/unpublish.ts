import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 判定を「適合」以外にしたとき、契約前の会社で公開中の診断結果（◎適合・申し込みボタン）を非公開に戻す。
 * done：戻した／none：公開中の結果が無い・契約後／failed：戻せたか分からない（お客様の画面に出たままのことがある）
 * 呼び出し側（ベレネッツの操作）で requireOperator を確かめてから使う。
 */
export async function unpublishIfDiagnosed(supabase: SupabaseClient, companyId: string): Promise<"done" | "none" | "failed"> {
  const { data: c, error: ce } = await supabase.from("companies").select("status").eq("id", companyId).maybeSingle();
  if (ce) return "failed";
  if (c?.status !== "diagnosed") return "none";
  const { data, error } = await supabase.from("diagnosis_results").update({ published_at: null }).eq("company_id", companyId).not("published_at", "is", null).select("company_id");
  if (error) return "failed";
  return data?.length ? "done" : "none";
}
