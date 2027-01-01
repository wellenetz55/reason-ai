import type { SupabaseClient } from "@supabase/supabase-js";
import type { GateCtx } from "@/lib/gates";
import { hasHole } from "@/lib/counter";
import { OWN_SOURCE } from "@/lib/profileItems";
import { currentStep, week35Step } from "@/lib/stages";
import { nicheAnswered, marketScored } from "@/lib/litmus";

/** 顧客のステップ進行判定に必要な数を一度に集める */
export async function loadGateCtx(supabase: SupabaseClient, companyId: string, status: string): Promise<GateCtx> {
  const [{ data: progress, error: pErr }, { data: brakes, error: bErr }, { data: ev, error: eErr }, step0Ready] = await Promise.all([
    supabase.from("v_divergence_progress").select("row_count, pair_count").eq("company_id", companyId).maybeSingle(),
    // 却下・保留した組のブレーキは数えない（使わない組で「4種類そろった」にしない）
    supabase.from("brakes").select("kind, counter_message, because, status, sheet_rows!inner(company_id, status)").eq("sheet_rows.company_id", companyId).eq("sheet_rows.status", "active").eq("status", "active"),
    supabase.from("evidences").select("id, sheet_rows!inner(company_id, status)").eq("sheet_rows.company_id", companyId).eq("sheet_rows.status", "active").eq("status", "adopted"), // AIの候補は数えない
    isStep0Ready(supabase, companyId),
  ]);
  if (pErr || bErr || eErr) console.error("loadGateCtx", pErr?.code, bErr?.code, eErr?.code);
  const kinds = new Set((brakes ?? []).map((b) => b.kind));
  const pairs = progress?.pair_count ?? 0;
  const mergeStarted = status === "week1_2" && pairs > 0 && pairs < 20 ? await isMergeStarted(supabase, companyId) : false;
  return {
    status,
    rows: progress?.pair_count ?? 0,
    rowsAll: progress?.row_count ?? 0,
    mergeStarted,
    brakeKinds: kinds.size,
    // 答えが無い、または ○ の穴が残っている答えは「まだ外れていない」
    brakesTotal: (brakes ?? []).length,
    brakesOpen: (brakes ?? []).filter((b) => !b.counter_message?.trim() || hasHole(b.counter_message) || hasHole(b.because)).length,
    evidences: (ev ?? []).length,
    step0Ready,
    failed: { rows: !!pErr, brakes: !!bErr, evidences: !!eErr },
  };
}

/** STEP 0 に何か入っているか：資料・URLが1つ以上、または会社の説明（承認・修正済み）が1項目以上 */
export async function isStep0Ready(supabase: SupabaseClient, companyId: string): Promise<boolean> {
  const [{ count: docs, error: docsErr }, { count: items, error: itemsErr }] = await Promise.all([
    supabase.from("company_documents").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    supabase.from("profile_items").select("key", { count: "exact", head: true }).eq("company_id", companyId).in("status", ["approved", "fixed"]),
  ]);
  if ((docs ?? 0) > 0 || (items ?? 0) > 0) return true;
  // 読めなかっただけのときは「空」と言い切らない（資料を入れ終えた会社の画面が「先に STEP 0 で…まだ何も入っていない」に変わり、押した操作も止まるため）
  if (docsErr || itemsErr) { console.error("isStep0Ready", docsErr?.code, itemsErr?.code); return true; }
  return false;
}

/** STEP 0 で、担当者の承認を待っている数。a＝「御社の説明」の下書き、b＝メンバーが答えた問い（AIの仮説だけの問いは数えない）。読めなかったときは 0（これまでの案内のまま） */
export async function countWaitingItems(supabase: SupabaseClient, companyId: string): Promise<{ a: number; b: number }> {
  const { data, error } = await supabase.from("profile_items").select("key, source").eq("company_id", companyId).eq("status", "draft");
  if (error) console.error("countWaitingItems", error.code);
  const list = data ?? [];
  return { a: list.filter((i) => i.key.startsWith("a")).length, b: list.filter((i) => i.key.startsWith("b") && i.source === OWN_SOURCE).length };
}

/**
 * STEP 2「まとめて絞る」が一通り終わっているか（ホームの案内用）。STEP 2 の画面（merge/page.tsx の done）と同じ見方：
 * 使っている組のすべてにレビューか御社の決定の記録があり、未対応（未決で、点数が1以上かAIの案が残っている組）が無い。
 * 読み取りに失敗したときは「終わっていない」として扱う（これまでの案内のまま）。
 */
export async function isMergeDone(supabase: SupabaseClient, companyId: string): Promise<boolean> {
  const [{ data: rows, error: rowsErr }, { data: diags, error: diagsErr }] = await Promise.all([
    supabase.from("sheet_rows").select("id, value_raw").eq("company_id", companyId).eq("status", "active"),
    supabase.from("row_diagnoses").select("row_id, vague_score, suggestion_value, resolved, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
  ]);
  if (rowsErr || diagsErr) return false;
  const activeIds = new Set((rows ?? []).map((r) => r.id));
  const dlist = (diags ?? []).filter((d) => activeIds.has(d.row_id));
  const open = dlist.filter((d) => d.resolved == null && (Number(d.vague_score) >= 1 || !!d.suggestion_value)).length;
  const reviewedAll = (rows ?? []).filter((r) => r.value_raw).every((r) => dlist.some((d) => d.row_id === r.id));
  return dlist.length > 0 && open === 0 && reviewedAll;
}

/**
 * STEP 2 のレビュー・決定を始めているか（1件でも記録があるか）。始めた会社は、却下で20組を割っても STEP 2 を閉じない
 * （merge/page.tsx・stageGuard.ts・左メニューと同じ決まり）。読めなかったときは false（これまでの案内のまま）
 */
async function isMergeStarted(supabase: SupabaseClient, companyId: string): Promise<boolean> {
  const { count, error } = await supabase.from("row_diagnoses").select("row_id, sheet_rows!inner(company_id)", { count: "exact", head: true }).eq("sheet_rows.company_id", companyId);
  if (error) console.error("isMergeStarted", error.code);
  return (count ?? 0) > 0;
}

/** 進み具合を読めなかったときの「いま進めること」。済んだ段階や「あと20組」を次の一歩として出さない（段階は指さず、左メニューから開いてもらう） */
const UNKNOWN_STEP = { key: "", title: "進み具合を読み込めませんでした", body: "読み込めなかっただけで、保存した内容が消えたわけではありません。少し待って、画面を読み込み直してください。作業を続けるときは、メニューから STEP を選んで開けます。何度開いても同じときは「エラーレポート」からお知らせください。" };

/** いま進める段階（ホームの「いま進めること」と左メニューの点滅に使う）。3〜5週目だけは進み具合を見て決める。pairs は組の数（読めなかったときは null） */
export async function loadNowStep(supabase: SupabaseClient, companyId: string, status: string, pairs: number | null) {
  if (status === "week1_2" && pairs === null) return UNKNOWN_STEP;
  // STEP 2 を始めたあとに却下で20組を割った会社を、STEP 1 の「あと○組で次に進めます」へ戻さない（STEP 2 は開いたままで、一通り終わっていることもある。終わったときの文はホームが出す）
  if (status === "week1_2" && pairs && pairs < 20 && (await isMergeStarted(supabase, companyId)))
    return { ...currentStep(status, 20), body: `「まとめて絞る」を始めています（いま${pairs}組）。残す言葉を選ぶ段階の続きです。組を足したいときは、いつでも STEP 1 に戻れます。` };
  if (status !== "week3_5") return currentStep(status, pairs ?? 0);
  const [ctx, { data: rows, error: rowsErr }, { data: niche, error: nicheErr }, { data: market, error: marketErr }] = await Promise.all([
    loadGateCtx(supabase, companyId, status),
    supabase.from("sheet_rows").select("id, value_raw, because_phrase").eq("company_id", companyId).eq("status", "active"),
    supabase.from("litmus_niche").select("row_id, judged_by, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
    supabase.from("litmus_market").select("row_id, scored_by, common_sense, investment, strength_asset, feasibility, beat_competitor, internal_passion, brand_purpose_fit, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId).eq("scored_by", "customer"),
  ]);
  if (rowsErr || nicheErr || marketErr) console.error("loadNowStep", rowsErr?.code, nicheErr?.code, marketErr?.code);
  const live = (rows ?? []).filter((r) => r.value_raw);
  const answered = new Set((niche ?? []).filter((n) => nicheAnswered(n)).map((n) => n.row_id));
  const scored = new Set((market ?? []).filter((m) => marketScored(m)).map((m) => m.row_id));
  const brakes = ctx.brakeKinds >= 4;
  const counter = (ctx.brakesTotal ?? 0) > 0 && ctx.brakesOpen === 0;
  const trust = live.length > 0 && live.every((r) => r.because_phrase?.trim());
  // 手前の段階が終わっていないと分かっていれば、それを案内する。そこまでを読めなかったときだけ「分からない」とする
  if (ctx.failed?.brakes || (brakes && counter && (rowsErr || (trust && (nicheErr || marketErr))))) return UNKNOWN_STEP;
  return week35Step({
    brakes,
    counter,
    trust,
    litmus: live.length > 0 && live.every((r) => answered.has(r.id) && scored.has(r.id)),
  });
}

