import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { nl } from "@/lib/limits";

type RowIn = { id: string; value_raw: string | null; experience_value_v1: string | null };
type DiagIn = { row_id: string; checked_at: string; resolved: string | null };

/** 空だった体験価値に、AIの下書きを付けた記録（sheet_row_reviews.column_key）。お客様の「直す」と分けておき、管理画面の「修正」の数には入れない */
export const EXPERIENCE_BY_AI = "experience_value_v1_ai";

/**
 * STEP 2：AIのレビューのあとで文が直された、まだ決めていない組の id を返す（STEP 1 の「直す」、空だった体験価値へのAIの下書きなど）。
 * レビューの記録（row_diagnoses）は、AIが見た文そのものを持っていない。直した記録（sheet_row_reviews の fix）のうち、
 * レビューのあとで最初のものの「直す前の文」が、AIが見た文にあたる。それがいまの文と違えば、指摘・点数・案は古い文へのもの。
 * 読めなかったときは空（これまでどおりの表示）。
 */
export async function editedAfterReview(supabase: SupabaseClient, rows: RowIn[], diags: DiagIn[]): Promise<Set<string>> {
  const out = new Set<string>();
  const open = diags.filter((d) => d.resolved == null && d.checked_at);
  if (!open.length) return out;
  const since = open.map((d) => d.checked_at).sort()[0];
  const { data } = await supabase.from("sheet_row_reviews").select("row_id, column_key, before_text, created_at")
    .in("row_id", open.map((d) => d.row_id)).eq("action", "fix").in("column_key", ["value_raw", "experience_value_v1", EXPERIENCE_BY_AI]).gt("created_at", since).order("created_at").limit(2000);
  const rowBy = new Map(rows.map((r) => [r.id, r]));
  const norm = (s: string | null | undefined) => nl(s ?? "").trim();
  for (const d of open) {
    const row = rowBy.get(d.row_id);
    if (!row) continue;
    const at = new Date(d.checked_at).getTime();
    for (const col of ["value_raw", "experience_value_v1"] as const) {
      const first = (data ?? []).find((v) => v.row_id === d.row_id && (v.column_key === col || (col === "experience_value_v1" && v.column_key === EXPERIENCE_BY_AI)) && new Date(v.created_at).getTime() > at);
      if (first && norm(first.before_text) !== norm(row[col])) out.add(d.row_id);
    }
  }
  return out;
}
