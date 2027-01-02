"use server";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { draftLitmus } from "@/server/litmus";
import { loadProfileContext } from "@/server/profile";
import { aiGuard, noteReadFailure } from "@/server/aiGuard";
import { createAdminClient } from "@/lib/supabase/admin";
import { MARKET_AXES, marketTotal, type AxisKey } from "@/lib/litmus";
import { MAX, cut, nl, oneLine } from "@/lib/limits";
import { sealCheck } from "@/server/seals";
import { MARKS } from "@/lib/litmus";

const ynText = (b: boolean | null | undefined) => (b === true ? "はい" : b === false ? "いいえ" : "わからない");
/** 封の記録に残す形：ニッチの2問。2問とも「わからない」も答えの1つなので、空にしない（空にすると、封をした答えが、理由も記録も無しに変わる） */
const nicheText = (q1: boolean | null | undefined, q2: boolean | null | undefined) => `問1 ${ynText(q1)}／問2 ${ynText(q2)}`;
/** 封の記録に残す形：市場の7軸（選んだ軸だけ） */
const marketText = (r: Record<string, unknown> | null | undefined) => !r ? "" : MARKET_AXES.map((a) => {
  const v = r[a.key] == null || r[a.key] === "" ? null : Number(r[a.key]);
  return v == null || Number.isNaN(v) ? null : `${a.label}${MARKS.find((m) => m.v === v)?.label ?? v}`;
}).filter(Boolean).join("・");

const BATCH = 8;
const TEXTS = "id, value_raw, experience_value, experience_value_v1, because_phrase";
/** AIに渡した組の文（提供価値・体験価値・なぜなら）を1つにしたもの。頼んだあとで直されたかを比べる */
const textsOf = (r: { value_raw: string | null; experience_value: string | null; experience_value_v1: string | null; because_phrase: string | null }) => [r.value_raw, r.experience_value ?? r.experience_value_v1, r.because_phrase].map(nl).join("\u0001");

/** まだAIの仮判定が無い組（BATCH 組ずつ）に、ニッチの2問と市場フィットの仮判定を付ける */
export async function requestLitmusDrafts() {
  const { supabase, company, user } = await requireStage("litmus");
  const [{ data: rows, error: rowsErr }, { data: niche, error: nicheErr }, profile] = await Promise.all([
    supabase.from("sheet_rows").select(TEXTS).eq("company_id", company.id).eq("status", "active").order("seq"),
    supabase.from("litmus_niche").select("row_id, ai_note, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id),
    loadProfileContext(supabase, company.id),
  ]);
  // 御社の内容（説明・資料・組）を読めなかったときは、AIに頼まずに知らせる
  if (!profile || rowsErr || nicheErr) {
    console.error("litmus.draft read", rowsErr?.code, nicheErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "litmus.draft");
    revalidatePath("/sheet/litmus");
    return;
  }
  const done = new Set((niche ?? []).filter((n) => n.ai_note).map((n) => n.row_id));
  const targets = (rows ?? []).filter((r) => r.value_raw && !done.has(r.id)).slice(0, BATCH)
    .map((r) => ({ id: r.id, value: r.value_raw as string, experience: r.experience_value ?? r.experience_value_v1, because: r.because_phrase, sent: textsOf(r) }));
  if (!targets.length) { revalidatePath("/sheet/litmus"); return; }
  const drafts = await aiGuard(supabase, company.id, user.id, "litmus.draft", () => draftLitmus({ companyName: company.name, profile, rows: targets }));
  if (!drafts) { revalidatePath("/sheet/litmus"); return; }
  const ids = new Set(targets.map((t) => t.id));
  // AIの仮判定は別の列・別の行（scored_by=ai）に置く。お客様の答えは上書きしない。
  // お客様のロールは scored_by=ai の行を書けないので、ここだけサーバ側（会社の行であることは上で確かめ済み）
  const admin = createAdminClient();
  // 待つ間に別の画面で文が直された組には入れない（直す前の文への判定が残り、その組は「仮判定済み」になって頼み直せなくなるため）。
  // 保留・却下になった組にも入れない。読み直せなかったときも入れない（一度入ると頼み直せないので、もう一度試してもらう）
  const { data: nowRows, error: nowErr } = await supabase.from("sheet_rows").select(TEXTS).eq("company_id", company.id).eq("status", "active").in("id", [...ids]);
  if (nowErr) {
    console.error("litmus.draft reread", nowErr.code);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "litmus.draft.error", payload: { msg: "save" } });
    revalidatePath("/sheet/litmus");
    return;
  }
  const nowBy = new Map((nowRows ?? []).map((r) => [r.id, textsOf(r)]));
  const gone = new Set(targets.filter((t) => !nowBy.has(t.id)).map((t) => t.id));
  const moved = new Set(targets.filter((t) => nowBy.has(t.id) && nowBy.get(t.id) !== t.sent).map((t) => t.id));
  const saved = new Set<string>(); // AIが同じ組を2度返しても、1組と数える
  let matched = 0;
  for (const d of drafts) {
    if (!ids.has(d.id) || gone.has(d.id) || moved.has(d.id)) continue;
    matched++;
    // 市場の仮判定を先に保存する。保存できなかった組は数えず、2問の側（ai_note）も書かない（書くと「仮判定済み」になり、次に押しても頼み直されない）
    const marks = d.marks as Partial<Record<AxisKey, number>>;
    if (Object.keys(marks).length) {
      const rec: Record<string, unknown> = { row_id: d.id, scored_by: "ai", scored_at: new Date().toISOString(), total: marketTotal(marks).total };
      for (const a of MARKET_AXES) rec[a.key] = a.key === "common_sense" ? (marks[a.key] ?? null)?.toString() ?? null : marks[a.key] ?? null;
      const { error: mErr } = await admin.from("litmus_market").upsert(rec, { onConflict: "row_id,scored_by" });
      if (mErr) { console.error("litmus_market.upsert(ai)", mErr.code); continue; }
    }
    const { error: nErr } = await admin.from("litmus_niche").upsert({ row_id: d.id, ai_q1: d.q1, ai_q2: d.q2, ai_note: d.note || "（判断の材料が足りません）" }, { onConflict: "row_id" });
    if (nErr) { console.error("litmus_niche.upsert(ai)", nErr.code); continue; }
    saved.add(d.id);
  }
  const n = saved.size;
  // 1組も保存できなかったときは、成功にせず知らせる（AIが返さなかったときと、保存に失敗したときを記録で分ける）
  const why = matched ? "save" : gone.size === targets.length ? "gone_litmus" : moved.size + gone.size === targets.length ? "moved_litmus" : "AIが仮判定を返しませんでした";
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: n ? "litmus.draft" : "litmus.draft.error", payload: n ? { n, asked: targets.length, moved: moved.size, gone: gone.size, left: targets.length - gone.size - moved.size - n } : { msg: why } });
  revalidatePath("/sheet/litmus");
}

type Result = { ok: boolean; error?: string };
/** 保存しなかったときの終わり方：画面を描き直し（送信中の表示を残さず、封の理由欄も出す）、理由を返す。選んだ値・書いた文は欄に残る（LitmusForm） */
const failed = (error: string): Result => { revalidatePath("/sheet/litmus"); return { ok: false, error }; };
const NOT_FOUND = "この組が見つかりませんでした。画面を読み込み直してください。";
/** 読み書きに失敗したとき。画面は描き直さない（描き直しでも読めないと、選んだ値・書いた文ごと欄が消えるため） */
const NOT_SAVED = "保存できませんでした。選んだ内容は、この欄に残っています。少し待って、もう一度保存してください。";
const NEED_REASON = "まだ保存していません。確認セッションで封をした内容を変えるときは、上の「変更の理由」を書いてから、もう一度保存してください。";

/** ニッチの2問に答える（はい／いいえ／わからない） */
export async function answerNiche(formData: FormData): Promise<Result> {
  const { supabase, company, user } = await requireStage("litmus");
  const rowId = String(formData.get("row_id"));
  const v = (k: string) => { const x = String(formData.get(k) ?? ""); return x === "yes" ? true : x === "no" ? false : null; };
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (rowErr) { console.error("litmus.save read", rowErr.code); return { ok: false, error: NOT_SAVED }; }
  if (!row) return failed(NOT_FOUND);
  // 封（確認セッション②）：封の時点で御社が答えていた2問を変えるときは、理由が要る（記録に残す）
  const { data: prev, error: prevErr } = await supabase.from("litmus_niche").select("q1_pain_urgency, q2_actively_seeking, judged_by").eq("row_id", rowId).maybeSingle();
  // 前の答えを読めなかったときは進めない（「まだ答えていない」として扱い、封をした答えが理由なしに変わるため）
  if (prevErr) { console.error("litmus_niche.select", prevErr.code); return { ok: false, error: NOT_SAVED }; }
  const before = prev?.judged_by === "customer" ? nicheText(prev.q1_pain_urgency, prev.q2_actively_seeking) : "";
  const seal = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [{ column: "litmus_niche.answer", rowId, createdAt: row.created_at, before, after: nicheText(v("q1"), v("q2")) }] });
  if (!seal.ok) return failed(NEED_REASON);
  const { error: saveErr } = await supabase.from("litmus_niche").upsert({ row_id: rowId, q1_pain_urgency: v("q1"), q2_actively_seeking: v("q2"), judged_by: "customer", updated_at: new Date().toISOString() }, { onConflict: "row_id" });
  // 保存できなかったときは、封の変更の記録も「答えた」という記録も残さない（変えていないのに「変更した」と残さない）
  if (saveErr) { console.error("litmus_niche.upsert", saveErr.code); return { ok: false, error: NOT_SAVED }; }
  await seal.record();
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "litmus.niche" });
  revalidatePath("/sheet/litmus");
  return { ok: true };
}

/** 市場フィットの自己評価（◎○△×）と、手の入れ方のメモ・大きさ（金額か件数）を保存 */
export async function saveMarket(formData: FormData): Promise<Result> {
  const { supabase, company, user } = await requireStage("litmus");
  const rowId = String(formData.get("row_id"));
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (rowErr) { console.error("litmus.save read", rowErr.code); return { ok: false, error: NOT_SAVED }; }
  if (!row) return failed(NOT_FOUND);
  const rec: Record<string, unknown> = { row_id: rowId, scored_by: "customer", scored_at: new Date().toISOString() };
  const marks: Partial<Record<AxisKey, number>> = {};
  for (const a of MARKET_AXES) {
    const raw = String(formData.get(a.key) ?? "");
    const n = ["0", "1", "2", "3"].includes(raw) ? Number(raw) : null;
    if (n !== null) marks[a.key] = n;
    rec[a.key] = a.key === "common_sense" ? (n === null ? null : String(n)) : n;
  }
  rec.total = marketTotal(marks).total;
  rec.magnitude_text = oneLine(formData.get("magnitude_text"), 300) || null;
  rec.zougenjofu = cut(String(formData.get("adjust_note") ?? "").trim(), MAX.value) || null;
  // 封（確認セッション②）：封の時点で御社が付けていた点数を変えるときは、理由が要る（大きさ・メモは対象外）
  const { data: prev, error: prevErr } = await supabase.from("litmus_market").select(MARKET_AXES.map((a) => a.key).join(", ")).eq("row_id", rowId).eq("scored_by", "customer").maybeSingle();
  if (prevErr) { console.error("litmus_market.select", prevErr.code); return { ok: false, error: NOT_SAVED }; }
  const seal = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [{ column: "litmus_market.score", rowId, createdAt: row.created_at, before: marketText(prev as Record<string, unknown> | null), after: marketText(rec) }] });
  if (!seal.ok) return failed(NEED_REASON);
  const { error: saveErr } = await supabase.from("litmus_market").upsert(rec, { onConflict: "row_id,scored_by" });
  // 保存できなかったときは、封の変更の記録も「評価した」という記録も残さない
  if (saveErr) { console.error("litmus_market.upsert", saveErr.code); return { ok: false, error: NOT_SAVED }; }
  await seal.record();
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "litmus.market" });
  revalidatePath("/sheet/litmus");
  return { ok: true };
}
