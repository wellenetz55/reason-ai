"use server";
import { SEAL_NEEDS_REASON, sealCheck, isSealed } from "@/server/seals";
import { sealTag } from "@/lib/seals";
import { isMember } from "@/lib/session";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { draftBrakes } from "@/server/brakes";
import { loadProfileContext } from "@/server/profile";
import { aiGuard, noteReadFailure } from "@/server/aiGuard";
import { BRAKE_KINDS, BRAKE_SOURCES, BRAKE_SOURCE_LABEL, EVIDENCE_TAG_LABEL } from "@/lib/brakes";
import { NO_CHANGE, brakeMark, movedUnder, unseen } from "@/lib/editBase";
import { encodeCounter } from "@/lib/history";
import { cut, nl } from "@/lib/limits";

const KINDS = new Set<string>(BRAKE_KINDS.map((k) => k.key));
const SOURCES = new Set<string>(BRAKE_SOURCES.map((s) => s.key));
const TAGS = ["fact", "verify", "hypothesis"];
const BRAKE_BATCH = 6; // 1回のAI呼び出しで扱う組数（6組×4種類≒24枚。返答が途中で切れない量）

/** ブレーキがまだ無い組（BRAKE_BATCH 組ずつ）に、AIの下書きを付ける */
export async function requestBrakeDrafts() {
  const { supabase, company, user } = await requireStage("brakes");
  const [{ data: rows, error: rowsErr }, { data: existing, error: hasErr }, profile, { data: past }] = await Promise.all([
    supabase.from("sheet_rows").select("id, value_raw, experience_value, experience_value_v1").eq("company_id", company.id).eq("status", "active").order("seq"),
    supabase.from("brakes").select("row_id, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id).eq("status", "active"),
    loadProfileContext(supabase, company.id),
    supabase.from("activity_log").select("payload").eq("company_id", company.id).in("event", ["brakes.draft", "brakes.draft.error"]).order("created_at", { ascending: false }).limit(20),
  ]);
  // 御社の内容（説明・資料・組）を読めなかったときは、AIに頼まずに知らせる（いまのブレーキを読めないまま頼むと、同じ組に下書きが重なって入る）
  if (!profile || rowsErr || hasErr) {
    console.error("brakes.draft read", rowsErr?.code, hasErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "brakes.draft");
    revalidatePath("/sheet/brakes");
    return;
  }
  const has = new Set((existing ?? []).map((b) => b.row_id));
  // 前にAIへ頼んだが1枚も返らなかった組は後回しにする（毎回先頭に来て、後ろの組に進めなくなるのを防ぐ）
  const skipped = new Set((past ?? []).flatMap((l) => ((l.payload as { skipped?: string[] } | null)?.skipped ?? [])));
  const pending = (rows ?? []).filter((r) => r.value_raw && !has.has(r.id));
  const targets = [...pending.filter((r) => !skipped.has(r.id)), ...pending.filter((r) => skipped.has(r.id))].slice(0, BRAKE_BATCH).map((r) => ({ id: r.id, value: r.value_raw as string, experience: r.experience_value ?? r.experience_value_v1 }));
  if (!targets.length) { revalidatePath("/sheet/brakes"); return; }
  const drafts = await aiGuard(supabase, company.id, user.id, "brakes.draft", () => draftBrakes({ companyName: company.name, profile, rows: targets }));
  if (!drafts) { revalidatePath("/sheet/brakes"); return; }
  // AIを待つ間に変わった組には入れない：二度押し等で先に下書きが入った組、提供価値・体験価値が直された組（直す前の文へのブレーキなので）、保留・却下にされた組
  const askedIds = targets.map((t) => t.id);
  const [{ data: after, error: afterErr }, { data: rowsNow, error: nowErr }] = await Promise.all([
    supabase.from("brakes").select("row_id").in("row_id", askedIds).eq("status", "active"),
    supabase.from("sheet_rows").select("id, value_raw, experience_value, experience_value_v1, status").eq("company_id", company.id).in("id", askedIds),
  ]);
  // 読み直せなかったときは入れずに知らせる（確かめないまま入れると、同じ組に下書きが重なることがある）
  if (afterErr || nowErr) {
    console.error("brakes.draft reread", afterErr?.code, nowErr?.code);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.draft.error", payload: { msg: "save" } });
    revalidatePath("/sheet/brakes");
    return;
  }
  const taken = new Set((after ?? []).map((b) => b.row_id));
  const live = new Map((rowsNow ?? []).filter((r) => r.status === "active").map((r) => [r.id, r]));
  const open = targets.filter((t) => !taken.has(t.id) && live.has(t.id));
  const ids = new Set(open.filter((t) => { const r = live.get(t.id)!; return nl(r.value_raw) === nl(t.value) && nl(r.experience_value ?? r.experience_value_v1) === nl(t.experience); }).map((t) => t.id));
  const moved = open.length - ids.size; // 待つ間に文が直されたため、下書きを入れなかった組の数
  const inserts = drafts.filter((d) => ids.has(d.id)).map((d) => ({ row_id: d.id, kind: d.kind, customer_words: d.words, source_tag: d.source, evidence_tag: d.tag, created_by: "ai", status: "active" }));
  if (inserts.length) {
    // 保存できなかったときは、入ったことにしない（押しても何も起きなかったように見えないよう、画面で知らせる）
    const { error: insErr } = await supabase.from("brakes").insert(inserts);
    if (insErr) {
      await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.draft.error", payload: { msg: "save" } });
      revalidatePath("/sheet/brakes");
      return;
    }
  }
  const got = new Set(inserts.map((x) => x.row_id));
  const skippedNow = [...ids].filter((id) => !got.has(id));
  // AIが1枚も返さなかった組は「ブレーキなし（AIが材料から見つけられなかった）」として残り続けるので、その旨を記録して画面で伝える
  if (inserts.length === 0 && ids.size > 0 && moved === 0) {
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.draft.error", payload: { msg: "AIが下書きを1枚も返しませんでした", skipped: skippedNow } });
    revalidatePath("/sheet/brakes");
    return;
  }
  // 頼んだ組がすべて、待つ間に直されたか、保留・却下にされたとき。黙って終わらせない（先に別の下書きが入っていた組があるときは、一覧に見えているので知らせない）
  if (ids.size === 0 && taken.size === 0) {
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.draft.error", payload: { msg: moved > 0 ? "moved_pair" : "gone" } });
    revalidatePath("/sheet/brakes");
    return;
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.draft", payload: { rows: targets.length, n: inserts.length, got: got.size, asked: targets.length, left: skippedNow.length + moved, skipped: skippedNow } });
  revalidatePath("/sheet/brakes");
}

/** now：「直す」を開いているあいだに内容が変わっていて保存しなかったとき、いま保存されている内容。moved：編集欄ごと一覧から消えるとき */
type Result = { ok: boolean; error?: string; now?: { words: string; source: string; tag: string }; moved?: boolean };
const SAVE_FAILED = "保存できませんでした。少し待って、もう一度お試しください。";
/** 読み書きに失敗したとき：「見つかりません」と言わない。画面は描き直さない（描き直しでも読めないと、書きかけの欄ごと消えるため） */
const NOT_SAVED: Result = { ok: false, error: SAVE_FAILED };
const ROW_GONE = "このブレーキの組は、別の画面で先に保留か却下になっていたため、何も変えていません。組は、STEP 1 の一覧に残っています。";
/** ブレーキと一緒に読んだ組（sheet_rows）が、いま使っている組か */
const rowLive = (r: unknown) => (r as { status?: string } | null)?.status === "active";

/** ブレーキ1枚を 直す／承認／保留（外す）／戻す。直す画面からは結果を受け取り、保存できなかったときは編集欄を閉じずに知らせる */
export async function saveBrakeWithResult(formData: FormData): Promise<Result> { return doSaveBrake(formData); }

async function doSaveBrake(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("brakes");
  const id = String(formData.get("id"));
  const action = String(formData.get("action")); // fix | approve | drop | restore
  // メンバーは承認・外す・戻すができない（直すだけ。直したブレーキは担当者の承認待ち）
  if (isMember(profile) && action !== "fix") { revalidatePath("/sheet/brakes"); return { ok: false, error: "承認・外す・戻すは担当者が行います。" }; }
  const { data: b, error: readErr } = await supabase.from("brakes").select("id, row_id, customer_words, source_tag, evidence_tag, status, counter_message, because, because_tag, counter_by, counter_approved_at, counter_history, created_at, sheet_rows!inner(company_id, status)").eq("id", id).eq("sheet_rows.company_id", company.id).maybeSingle();
  if (readErr) { console.error("brakes.save read", readErr.code); return NOT_SAVED; }
  if (!b) { revalidatePath("/sheet/brakes"); return { ok: false, error: "このブレーキが見つかりませんでした。画面を読み込み直してください。" }; } // 早く戻るときも画面を描き直す（送信中の表示が残らないように）
  // 組が別の画面で保留・却下になっていたら、変えずに知らせる（変えても一覧に出ず、できたのか分からないまま消えるため）
  if (!rowLive(b.sheet_rows)) { revalidatePath("/sheet/brakes"); return { ok: false, moved: true, error: ROW_GONE }; }
  // 別の画面で先に外されたブレーキを、古い画面から直したり承認したりしない（一覧に出ないまま変わるため）
  if ((action === "fix" || action === "approve") && b.status !== "active") { revalidatePath("/sheet/brakes"); return { ok: false, moved: true, error: "このブレーキは、別の画面で先に外されていたため、保存していません。使うときは「外したブレーキ」から戻してください。" }; }
  const markNow = brakeMark(b.source_tag, b.evidence_tag);
  // 画面で見ていた言葉・出所・印と、いまの内容が違うときは承認しない
  if (action === "approve" && (unseen(formData.get("shown"), b.customer_words) || unseen(formData.get("shown_mark"), markNow))) { revalidatePath("/sheet/brakes"); return { ok: false, error: "このブレーキは、別の画面で先に変わっていたため、承認していません。いま出ている内容を確かめて、まだ承認していないときは、もう一度「承認」を押してください。" }; }
  // 封（確認セッション②）：封の時点であったブレーキは外せず、言葉を変えるときは理由が要る
  // 外したブレーキを戻すのも、封の時点の状態を変えることになるので止める（必要ならベレネッツが封をし直す）
  if ((action === "drop" || action === "restore") && (await isSealed(supabase, company.id, "brakes.status", b.created_at))) { revalidatePath("/sheet/brakes"); return { ok: false, error: "確認セッションで封をしたブレーキは、外したり戻したりできません。" }; }
  const patch: Record<string, unknown> = {};
  let recordSeal: (() => Promise<void>) | null = null; // 封の変更の記録は、保存できたあとに書く
  if (action === "fix") {
    const words = cut(String(formData.get("words") || "").trim(), 400);
    if (!words) { revalidatePath("/sheet/brakes"); return { ok: false, error: "お客様の心の声を入力してください（空白だけでは保存できません）。" }; } // 空白だけ（画面側の入力チェックで先に止まる）
    // 「直す」を開いているあいだに変わっていたら、開いた時点の内容で上書きしない（古い言葉に戻ると、STEP 4 の答えまで外れるため）
    if (movedUnder(formData.get("base"), b.customer_words, words) || (unseen(formData.get("base_mark"), markNow) && brakeMark(String(formData.get("source") || "own"), String(formData.get("tag") || "hypothesis")) !== markNow)) {
      revalidatePath("/sheet/brakes");
      return {
        ok: false, now: { words: b.customer_words ?? "", source: b.source_tag ?? "", tag: b.evidence_tag ?? "hypothesis" },
        error: `編集欄を開いているあいだに、このブレーキが別の画面で変わっていたため、まだ保存していません。\nいま保存されている内容：「${b.customer_words ?? ""}」（${BRAKE_SOURCE_LABEL[b.source_tag ?? ""] ?? "出所なし"}・${EVIDENCE_TAG_LABEL[b.evidence_tag ?? ""] ?? "仮説"}）\n御社が言葉を書き換えていたときは、上の欄をそのまま残しています（書き換えていなかったときは、この内容に入れ替えました）。もう一度押すと、上の欄の内容で保存します。`,
      };
    }
    // メンバーが何も書き換えずに保存したときは、担当者の承認を外さない・AIの下書きの印を消さない（編集欄の出所は「AIの推測」を「自社の実感」と出すので、その違いは数えない）
    const sourceShown = !b.source_tag || b.source_tag === "ai" ? "own" : b.source_tag;
    if (isMember(profile) && words === cut(nl(b.customer_words).trim(), 400) && String(formData.get("source") || "own") === sourceShown && String(formData.get("tag") || "hypothesis") === (b.evidence_tag ?? "hypothesis")) { revalidatePath("/sheet/brakes"); return { ok: false, error: NO_CHANGE }; }
    // 言葉が変わると STEP 4 の答え（④⑥）も外れるので、答えの封も一緒に確かめ、変更の記録に残す
    const clears = words !== nl(b.customer_words) && !!b.counter_message?.trim();
    const t = sealTag(b);
    const seal = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [
      { column: "brakes.customer_words", rowId: b.row_id, createdAt: b.created_at, before: b.customer_words, after: words },
      ...(clears ? [
        { column: "brakes.counter_message", rowId: b.row_id, createdAt: b.created_at, before: b.counter_message as string | null, after: "", tag: t },
        { column: "brakes.because", rowId: b.row_id, createdAt: b.created_at, before: b.because as string | null, after: "", tag: t },
      ] : []),
    ] });
    if (!seal.ok) { revalidatePath("/sheet/brakes"); return { ok: false, error: SEAL_NEEDS_REASON }; }
    recordSeal = seal.record;
    const source = String(formData.get("source") || "own");
    const tag = String(formData.get("tag") || "hypothesis");
    patch.customer_words = words;
    patch.source_tag = SOURCES.has(source) ? source : "own";
    patch.evidence_tag = TAGS.includes(tag) ? tag : "hypothesis";
    patch.created_by = "customer";
    patch.approved_at = isMember(profile) ? null : new Date().toISOString();
    // ブレーキの言葉が変わったら、STEP 4 の答えは別の言葉に向けて書いたものなので外す（前の答えは履歴に残す）
    if (words !== nl(b.customer_words) && b.counter_message?.trim()) {
      patch.counter_history = [...((b.counter_history as string[] | null) ?? []), encodeCounter({ c: b.counter_message, b: (b.because as string | null) ?? null, t: (b.because_tag as string | null) ?? null, a: (b.counter_by as string | null) ?? null })].slice(-5);
      patch.counter_message = null;
      patch.because = null;
      patch.because_tag = "hypothesis";
      patch.counter_by = null;
      patch.counter_approved_at = null;
    }
  } else if (action === "approve") {
    patch.approved_at = new Date().toISOString();
  } else if (action === "drop") {
    patch.status = "dropped";
    patch.approved_at = null;
  } else if (action === "restore") {
    patch.status = "active";
  } else { revalidatePath("/sheet/brakes"); return { ok: false, error: SAVE_FAILED }; }
  // 保存できなかったとき（失敗、または1行も変わらなかった）は、できたことにしない。「直す」の編集欄は閉じず、書いた文を残す。見直しの記録も残さない
  const { data: saved, error: saveErr } = await supabase.from("brakes").update(patch).eq("id", id).select("id");
  if (saveErr || !saved?.length) return NOT_SAVED;
  if (recordSeal) await recordSeal();
  if (action !== "restore") {
    await supabase.from("sheet_row_reviews").insert({ row_id: b.row_id, column_key: "brake_words", action: action === "drop" ? "hold" : action, before_text: b.customer_words, after_text: action === "fix" ? patch.customer_words : b.customer_words, reviewer_id: user.id });
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.save", payload: { action } });
  revalidatePath("/sheet/brakes");
  revalidatePath("/sheet/counter");
  return { ok: true };
}

/** 御社がブレーキを自分で1枚追加する */
export async function addBrake(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("brakes");
  const rowId = String(formData.get("row_id"));
  const kind = String(formData.get("kind") || "");
  const words = cut(String(formData.get("words") || "").trim(), 400);
  const source = String(formData.get("source") || "own");
  const tag = String(formData.get("tag") || "hypothesis");
  if (!KINDS.has(kind) || !words) { revalidatePath("/sheet/brakes"); return { ok: false, error: "お客様の心の声を入力してください（空白だけでは保存できません）。" }; } // 空白だけ（画面側の入力チェックで先に止まる）。早く戻るときも画面を描き直す
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, status").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (rowErr) { console.error("brakes.add read", rowErr.code); return NOT_SAVED; }
  if (!row) { revalidatePath("/sheet/brakes"); return { ok: false, error: "この組が見つかりませんでした。画面を読み込み直してください。" }; }
  if (!rowLive(row)) { revalidatePath("/sheet/brakes"); return { ok: false, moved: true, error: ROW_GONE }; }
  const { error: addErr } = await supabase.from("brakes").insert({ row_id: rowId, kind, customer_words: words, source_tag: SOURCES.has(source) ? source : "own", evidence_tag: TAGS.includes(tag) ? tag : "hypothesis", created_by: "customer", status: "active", approved_at: isMember(profile) ? null : new Date().toISOString() }); // メンバーが足したブレーキは担当者の承認待ち
  // 足せなかったときは、できたことにしない（入力欄を閉じず、書いた文を残す）
  if (addErr) return NOT_SAVED;
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "brakes.add", payload: { kind } });
  revalidatePath("/sheet/brakes");
  return { ok: true };
}
