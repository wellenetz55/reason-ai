"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/session";
import { MARKET_AXES, MARK_LABEL, marketTotal, opNow, rankKey, type AxisKey } from "@/lib/litmus";
import { fateOf } from "@/lib/editBase";
import { cut } from "@/lib/limits";
import { sealOn, type Seal } from "@/lib/seals";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 画面へ戻して理由・結果を出す。描き直しを頼んでから戻す（頼まないと、途中で止めたときに「少々お待ちください」が最長60秒残る） */
const back = (companyId: string, q: string): never => { revalidatePath(`/admin/${companyId}/litmus`); redirect(`/admin/${companyId}/litmus?${q}`); };

const mark = (s: string) => (["0", "1", "2", "3"].includes(s) ? Number(s) : null);

/** now：この画面を開いたあとに別の画面で変わっていて保存しなかったとき、いまの内容 */
type ScoreResult = { ok: boolean; error?: string; done?: string; now?: Record<string, string> };

/**
 * ベレネッツの採点を1組ぶん保存（◎○△×・大きさ・回天のステップ・手の入れ方・仮順位）。
 * 書き換えた欄だけを書く（開いたままの画面の古い内容で、別の画面で入れた点・仮順位を消さないため）。できなかったときは理由を返し、書いた内容は欄に残す（ScoreForm）
 */
export async function saveOperatorScore(formData: FormData): Promise<ScoreResult> {
  const { supabase, user } = await requireOperator();
  const companyId = String(formData.get("company_id") ?? "");
  const rowId = String(formData.get("row_id") ?? "");
  const GONE = { ok: false, error: "この会社の組が見つかりませんでした。保存していません。" };
  const NOT_SAVED = { ok: false, error: "採点を保存できませんでした。選んだ点と書いた文は欄に残しています。少し待って、もう一度お試しください。" };
  if (!UUID.test(companyId) || !UUID.test(rowId)) return GONE;
  // その行がその会社のものか（URLのcompany_idと行の会社を突き合わせる）
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, seq").eq("id", rowId).eq("company_id", companyId).maybeSingle();
  if (rowErr) { console.error("saveOperatorScore.row", rowErr.code); return NOT_SAVED; }
  if (!row) return GONE;
  // 回天のステップ・仮順位はログイン中のロールからは読めない列なので、確かめたあとサーバ側で読み書きする
  const admin = createAdminClient();
  const { data: cur, error: curErr } = await admin.from("litmus_market").select("*").eq("row_id", rowId).eq("scored_by", "operator").maybeSingle();
  if (curErr) { console.error("saveOperatorScore.read", curErr.code); return NOT_SAVED; }
  const now = opNow(cur);
  const keys = Object.keys(now);
  const sent = (k: string) => String(formData.get(k) ?? "").trim();
  const fate = Object.fromEntries(keys.map((k) => [k, fateOf(formData.get(`seen_${k}`), now[k], sent(k))]));
  const moved = keys.filter((k) => fate[k] === "moved");
  if (moved.length) {
    const NAME: Record<string, string> = { ...Object.fromEntries(MARKET_AXES.map((a) => [a.key, a.label])), magnitude_score: "大きさ（マグニチュード）", kaiten_step: "回天のステップ", rank: "仮順位", zougenjofu: "増減除付", magnitude_text: "大きさ（金額か件数）" };
    const show = (k: string) => !now[k] ? "（なし）" : k === "magnitude_score" || MARKET_AXES.some((a) => a.key === k) ? MARK_LABEL[Number(now[k])] ?? now[k] : now[k];
    return { ok: false, now, error: `この画面を開いたあとに、No.${row.seq} の採点が別の画面で変わっていたため、まだ保存していません。\n${moved.map((k) => `いまの「${NAME[k]}」：${show(k)}`).join("\n")}\n選んだ点と書いた文は欄に残しています（手を付けていない欄は、いまの内容に入れ替えました）。欄の内容でよければ、もう一度押してください。` };
  }
  const parse = (k: string): string | number | null => {
    const s = sent(k), n = Number(s);
    if (k === "zougenjofu") return cut(s, 1000) || null;
    if (k === "magnitude_text") return cut(s, 500) || null;
    if (k === "kaiten_step") return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
    if (k === "rank") return s !== "" && Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
    return k === "common_sense" && mark(s) !== null ? String(mark(s)) : mark(s);
  };
  const patch = Object.fromEntries(keys.filter((k) => fate[k] === "write").map((k) => [k, parse(k)]));
  const url = `/admin/${companyId}/litmus`;
  if (!Object.keys(patch).length) { revalidatePath(url); return { ok: true, done: `書き換えた所が無いため、No.${row.seq} の採点は変えていません。いまの内容を出しています。` }; }
  const after = { ...(cur ?? {}), ...patch } as Partial<Record<AxisKey, number | string | null>> & { magnitude_score?: number | null };
  const { error } = await admin.from("litmus_market").upsert({ row_id: rowId, scored_by: "operator", scored_at: new Date().toISOString(), ...patch, total: marketTotal(after).total + Number(after.magnitude_score ?? 0) }, { onConflict: "row_id,scored_by" });
  if (error) { console.error("saveOperatorScore", error.message); return NOT_SAVED; }
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.litmus.score", payload: { row_id: rowId } });
  revalidatePath(url);
  return { ok: true, done: `No.${row.seq} の採点を保存しました。` };
}

/** 仮順位をお客様のシート（sheet_rows.rank）に確定する。仮順位の無い組は順位を外す。1位を主役（is_primary）にする */
export async function confirmRanking(formData: FormData) {
  const { supabase, user } = await requireOperator();
  const companyId = String(formData.get("company_id") ?? "");
  if (!UUID.test(companyId)) return;
  const [{ data: rows, error: re }, { data: ops, error: oe }, { data: locks, error: le }] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq, rank, created_at").eq("company_id", companyId).eq("status", "active"),
    createAdminClient().from("litmus_market").select("row_id, rank, sheet_rows!inner(company_id)").eq("scored_by", "operator").eq("sheet_rows.company_id", companyId),
    supabase.from("sheet_locks").select("id, session, columns, locked_at, is_provisional").eq("company_id", companyId).order("locked_at", { ascending: false }),
  ]);
  // 封を読めないまま進むと、封をした順位が、変更の記録なしに変わってしまう
  if (re || oe || le) return back(companyId, "error=" + encodeURIComponent("組と仮順位（または封）を読み込めませんでした。順位は変えていません。もう一度ボタンを押してください"));
  // 外した組・保留の組に残っている仮順位は数えない（重なりの判定や1位がずれないように）
  const active = new Set((rows ?? []).map((r) => r.id as string));
  const rankOf = new Map((ops ?? []).filter((o) => o.rank != null && active.has(o.row_id as string)).map((o) => [o.row_id as string, o.rank as number]));
  // 画面に出ていた仮順位と、いまの仮順位が違えば確定しない（開いたままの画面から押して、見ていない順位がお客様のシートに出ないように）
  const seen = formData.get("seen_ranks");
  if (seen !== null && String(seen) !== rankKey([...rankOf])) return back(companyId, "error=" + encodeURIComponent("画面に出ていた一覧から、仮順位が変わったか、組が増減していたため、まだ確定していません。下の一覧に、いまの仮順位を出しています。確かめてから、もう一度「仮順位をお客様のシートに確定する」を押してください"));
  if (rankOf.size === 0) return back(companyId, "error=" + encodeURIComponent("いまある組に、仮順位がまだ1つも入っていません"));
  const nums = [...rankOf.values()];
  if (new Set(nums).size !== nums.length) return back(companyId, "error=" + encodeURIComponent("同じ順位が2つ以上あります。重ならないように直してから確定してください"));
  // 仮順位が 2,3,4 のように1から始まらない・飛んでいるときは、並びのまま 1,2,3… に詰める（1位＝主役の組が必ずできるように）
  const order = [...rankOf.entries()].sort((a, b) => a[1] - b[1]);
  const renumbered = order.some(([, v], i) => v !== i + 1);
  order.forEach(([id], i) => rankOf.set(id, i + 1));
  const top = 1;
  // 全行を一度外してから付け直す（順位は active の行だけ）
  const { error: e1 } = await supabase.from("sheet_rows").update({ rank: null, is_primary: false }).eq("company_id", companyId);
  if (e1) return back(companyId, "error=" + encodeURIComponent(`確定できませんでした：${e1.message}`));
  let missed = 0; // 順位を付け直せなかった組。封の記録とお知らせは、実際に入った順位で書く
  for (const r of rows ?? []) {
    const n = rankOf.get(r.id);
    if (n === undefined) continue;
    const { data: saved, error } = await supabase.from("sheet_rows").update({ rank: n, is_primary: n === top }).eq("id", r.id).eq("company_id", companyId).select("id");
    if (error || !saved?.length) { missed++; rankOf.delete(r.id); }
  }
  // 順位に封をしたあと（確認セッション②、または②のあとに足して③で封をした組）に確定し直したときは、封の変更の記録に残す（封をした順位が、記録なしで変わらないように）
  const changed = (rows ?? []).flatMap((r) => {
    const s = (r.rank ?? null) === (rankOf.get(r.id) ?? null) ? null : sealOn((locks ?? []) as Seal[], "sheet_rows.rank", r.created_at as string);
    return s ? [{ r, lockId: s.id, before: r.rank == null ? null : `${r.rank}位`, after: rankOf.has(r.id) ? `${rankOf.get(r.id)}位` : null }] : [];
  });
  let unrecorded = ""; // 記録に残せなかった変更（No.と前後の順位）
  if (changed.length) {
    const { error: he } = await createAdminClient().from("sheet_lock_history").insert(changed.map((c) => ({
      lock_id: c.lockId, row_id: c.r.id, column_key: "sheet_rows.rank", before_text: c.before, after_text: c.after,
      reason: "ベレネッツが順位を確定し直した", changed_by: user.id,
    })));
    if (he) {
      console.error("confirmRanking.history", he.code);
      unrecorded = changed.slice(0, 30).map((c) => `No.${c.r.seq} ${c.before ?? "なし"}→${c.after ?? "なし"}`).join("、") + (changed.length > 30 ? ` ほか${changed.length - 30}組` : "");
    }
  }
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.litmus.rank", payload: { n: rankOf.size, ...(missed ? { missed } : {}), ...(unrecorded ? { unrecorded } : {}) } });
  revalidatePath(`/admin/${companyId}/litmus`);
  revalidatePath(`/admin/${companyId}`);
  // もう一度押しても、順位はもう変わっているので記録は残らない。押し直しは案内しない
  const noRecord = unrecorded ? `変わった順位を、封の「変更の記録」に残せませんでした（あとから自動では残りません。次を控えておいてください：${unrecorded}）` : "";
  if (missed) return back(companyId, "error=" + encodeURIComponent(`${noRecord ? noRecord + "。また、" : ""}${missed}組の順位を保存できませんでした（お客様のシートでは、その組の順位が空いています）。もう一度「仮順位をお客様のシートに確定する」を押してください`));
  if (noRecord) return back(companyId, "error=" + encodeURIComponent(`${rankOf.size}組の順位をお客様のシートに確定しましたが、${noRecord}`));
  back(companyId, `notice=${encodeURIComponent(`${rankOf.size}組の順位をお客様のシートに確定しました${renumbered ? "（仮順位が1から続いていなかったため、並びのまま1・2・3…に詰めました）" : ""}`)}`);
}

/** ベレネッツの合計点が高い順に仮順位を入れ直す（同点は御社の自己評価の合計で。2問とも「いいえ」の保留候補と、未採点の組は順位を外す） */
export async function autoRank(formData: FormData) {
  const { supabase } = await requireOperator();
  const companyId = String(formData.get("company_id") ?? "");
  if (!UUID.test(companyId)) return;
  const [{ data: rows, error: re }, { data: market, error: me }, { data: niche, error: ne }] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq").eq("company_id", companyId).eq("status", "active"),
    supabase.from("litmus_market").select("row_id, scored_by, total, common_sense, investment, strength_asset, feasibility, beat_competitor, internal_passion, brand_purpose_fit, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
    supabase.from("litmus_niche").select("row_id, q1_pain_urgency, q2_actively_seeking, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
  ]);
  if (re || me || ne) return back(companyId, "error=" + encodeURIComponent("採点を読み込めませんでした。仮順位は変えていません。もう一度ボタンを押してください"));
  const op = new Map((market ?? []).filter((m) => m.scored_by === "operator").map((m) => [m.row_id as string, m.total as number | null]));
  // 点を1つも入れずに文や仮順位だけを保存した組は、合計が0点で残っている。画面の一覧で「未」と出る組と同じ見方で、未採点として外す
  const scored = new Set((market ?? []).filter((m) => m.scored_by === "operator" && marketTotal(m).filled > 0).map((m) => m.row_id as string));
  const cu = new Map((market ?? []).filter((m) => m.scored_by === "customer").map((m) => [m.row_id as string, (m.total as number | null) ?? 0]));
  const hold = new Set((niche ?? []).filter((n) => n.q1_pain_urgency === false && n.q2_actively_seeking === false).map((n) => n.row_id as string));
  const ranked = (rows ?? [])
    .filter((r) => scored.has(r.id) && op.get(r.id) != null && !hold.has(r.id))
    .sort((a, b) => (op.get(b.id)! - op.get(a.id)!) || ((cu.get(b.id) ?? 0) - (cu.get(a.id) ?? 0)) || a.seq - b.seq);
  if (!ranked.length) return back(companyId, "error=" + encodeURIComponent("ベレネッツの採点が入った組がまだありません"));
  const pos = new Map(ranked.map((r, i) => [r.id, i + 1]));
  const admin = createAdminClient();
  let missed = 0;
  for (const r of rows ?? []) {
    if (!op.has(r.id)) continue;
    const { error } = await admin.from("litmus_market").update({ rank: pos.get(r.id) ?? null }).eq("row_id", r.id).eq("scored_by", "operator");
    if (error) missed++;
  }
  revalidatePath(`/admin/${companyId}/litmus`);
  if (missed) return back(companyId, "error=" + encodeURIComponent(`${missed}組の仮順位を保存できませんでした。前の仮順位が残っている組があります。もう一度ボタンを押してください`));
  back(companyId, `notice=${encodeURIComponent(`合計点の高い順に${ranked.length}組へ仮順位を入れました（まだお客様のシートには出ていません）`)}`);
}
