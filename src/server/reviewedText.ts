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

/**
 * STEP 6：AIの仮判定のあとで、AIが見た文（提供価値・体験価値・なぜなら）が直された組の id を返す。見方は editedAfterReview と同じ。
 * 仮判定は組に1度だけ付くので、文を直しても前の文への判定が残る。画面で、そうと分かるように出すため。
 * judgedAt：組の id → 仮判定の時刻。読めなかったときは空（これまでどおりの表示）。
 */
export async function editedAfterLitmus(supabase: SupabaseClient, rows: { id: string; value_raw: string | null; experience: string | null; /** STEP 5 の体験価値が入っているか（画面とAIには、STEP 1 の文ではなくそちらが使われる） */ polished: boolean; because: string | null }[], judgedAt: Map<string, string>): Promise<Set<string>> {
  const out = new Set<string>();
  const list = rows.filter((r) => judgedAt.has(r.id));
  if (!list.length) return out;
  const COLS = { value_raw: ["value_raw"], experience: ["experience_value_v1", EXPERIENCE_BY_AI, "experience_value"], because: ["because_phrase"] } as const;
  const since = list.map((r) => judgedAt.get(r.id)!).sort()[0];
  const { data, error } = await supabase.from("sheet_row_reviews").select("row_id, column_key, before_text, after_text, created_at")
    .in("row_id", list.map((r) => r.id)).eq("action", "fix").in("column_key", Object.values(COLS).flat()).gt("created_at", since).order("created_at").limit(2000);
  if (error) console.error("editedAfterLitmus", error.code);
  const norm = (s: string | null | undefined) => nl(s ?? "").trim();
  for (const r of list) {
    const at = new Date(judgedAt.get(r.id)!).getTime();
    for (const k of ["value_raw", "experience", "because"] as const) {
      const first = (data ?? []).find((v) => v.row_id === r.id && (COLS[k] as readonly string[]).includes(v.column_key) && !(r.polished && v.column_key === EXPERIENCE_BY_AI && norm(v.after_text) !== norm(r.experience)) && new Date(v.created_at).getTime() > at);
      if (first && norm(first.before_text) !== norm(r[k])) out.add(r.id);
    }
  }
  return out;
}
