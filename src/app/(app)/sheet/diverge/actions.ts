"use server";
import { sealCheck, isSealed } from "@/server/seals";
import { isMember } from "@/lib/session";
import { MAX, cut, nl, oneLine } from "@/lib/limits";
import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { requireStage } from "@/server/stageGuard";
import { draftRows, draftExperiences, FACETS, type FacetKey } from "@/server/sheet";
import { aiGuard, noteReadFailure } from "@/server/aiGuard";
import { loadProfileContext } from "@/server/profile";
import type { KeepResult } from "@/components/KeepForm";
import { EXPERIENCE_BY_AI } from "@/server/reviewedText";
import { movedUnder, NO_CHANGE } from "@/lib/editBase";
import { valueBody } from "@/lib/subject";

type Sb = Awaited<ReturnType<typeof requireStage>>["supabase"];
async function nextSeq(supabase: Sb, companyId: string) {
  const { data } = await supabase.from("sheet_rows").select("seq").eq("company_id", companyId).order("seq", { ascending: false }).limit(1).maybeSingle();
  return (data?.seq ?? 0) + 1;
}

/**
 * 番号（seq）をつけて1行追加する。同時に追加されて番号がぶつかったら（unique違反 23505）、番号を取り直して入れ直す。
 * 黙って1行消える、を起こさない。
 */
async function insertRow(supabase: Sb, companyId: string, row: Record<string, unknown>): Promise<number | null> {
  for (let i = 0; i < 5; i++) {
    const seq = await nextSeq(supabase, companyId);
    const { error } = await supabase.from("sheet_rows").insert({ ...row, company_id: companyId, seq });
    if (!error) return seq;
    if (error.code !== "23505") return null;
  }
  return null;
}

/**
 * 面をURLで選んでいない画面（おすすめの面が出ている画面）から足したときは、押した面をURLに残す。
 * 残さないと、足した直後に「まだ組が少ない面」が入れ替わり、見出しと問いが別の面に切り替わる。
 */
function stayOnFacet(formData: FormData, facet: FacetKey): void {
  // 履歴は増やさない（「戻る」で面なしの画面に戻らないように）
  if (!formData.get("pinned")) redirect(`/sheet/diverge?facet=${facet}`, RedirectType.replace);
}

/** 1組足す。足せなかったときは理由を返し、書いた文は欄に残す（KeepForm）。足せたことは画面のお知らせ（lastRowNotice）が出す */
export async function addRow(formData: FormData): Promise<KeepResult> {
  const { supabase, company, user, profile } = await requireStage("diverge");
  const value = cut(String(formData.get("value") || "").trim(), MAX.value);
  const facetIn = String(formData.get("facet") || "functional");
  const facet = (FACETS.some((f) => f.key === facetIn) ? facetIn : "functional") as FacetKey;
  const r0 = Math.trunc(Number(formData.get("round"))); const round = r0 >= 1 && r0 <= 20 ? r0 : 1;
  const target = oneLine(formData.get("target"), MAX.target) || null;
  const experience = cut(String(formData.get("experience") || "").trim(), MAX.value) || null;
  // 空白だけのときは足さない（画面側の入力チェックで先に止まる）。早く戻るときも画面を描き直す（送信中の表示が残らないように）
  if (!value) { revalidatePath("/sheet/diverge"); return { ok: false, error: "「御社は、」の欄を入力してください（空白だけでは足せません）。" }; }
  // 提供価値・体験価値の両方が同じ文の組がもうあれば足さない（通信が途切れて結果が届かず、もう一度押したとき、同じ組が2つ並んで20組・30組に二重に数えられるため）。読めなかったときは、そのまま足す
  const { data: same } = await supabase.from("sheet_rows").select("seq, value_raw, experience_value_v1, status").eq("company_id", company.id).neq("status", "merged").order("seq");
  const key = (v: string | null, e: string | null) => JSON.stringify([nl(v).trim(), nl(e).trim()]);
  const dups = (same ?? []).filter((r) => key(r.value_raw, r.experience_value_v1) === key(value, experience));
  const dup = dups.find((r) => r.status === "active") ?? dups[0]; // 使っている組があれば、そちらを案内する（外した組を戻すと、同じ組が2つになるため）
  if (dup) {
    revalidatePath("/sheet/diverge");
    const where = `No.${dup.seq}${dup.status === "held" ? "（保留）" : dup.status === "dropped" ? "（却下）" : ""}`;
    const unit = experience ? "組" : "行";
    // 保留・却下にしてある組は、書き直しても足せないので、使う組に戻す方法を案内する
    const back = dup.status !== "held" && dup.status !== "dropped" ? "" : isMember(profile) ? `その${unit}をまた使うときは、御社の担当者（主担当）に「戻す」を押してもらってください（確認セッションで封をした組は、戻せません）。` : `その${unit}をまた使うときは、一覧でその${unit}の「戻す」を押してください（確認セッションで封をした組は、戻せません）。`;
    return { ok: false, error: `同じ文の${unit}が、下の一覧の ${where} にもうあるため、足していません（${back ? `同じ${unit}が2つ並ばないようにするため` : "二重に数えないため"}です）。${back}別の組を足すときは、欄の文を書き換えてください。` };
  }
  const seq = await insertRow(supabase, company.id, { value_raw: value, experience_value_v1: experience, facet, round, target, created_by: "customer" });
  // 足せなかったことも記録する（少し前に足した行の「足しました」のお知らせを、続けて出さないため）
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.add", payload: { seq, facet, ...(experience ? {} : { half: true }) } });
  revalidatePath("/sheet/diverge");
  if (seq === null) return { ok: false, error: "足せませんでした。書いた文は欄に残しています。少し待って、もう一度「1組足す」を押してください。続くときは「エラーレポート」からお知らせください。" };
  stayOnFacet(formData, facet);
  return { ok: true };
}

/** now：「直す」を開いているあいだに文が変わっていて保存しなかったとき、いま保存されている文 */
type ReviewResult = { ok: boolean; error?: string; now?: { value: string; experience: string } };

/** 行の承認・直す・保留・確定。結果を画面に返し、できなかったときはその組の下に理由を出す（「直す」では編集欄を閉じない） */
export async function reviewRowWithResult(formData: FormData): Promise<ReviewResult> { return doReviewRow(formData); }

async function doReviewRow(formData: FormData): Promise<ReviewResult> {
  const { supabase, company, user, profile } = await requireStage("diverge");
  const rowId = String(formData.get("row_id"));
  const action = String(formData.get("action")) as "approve" | "fix" | "hold" | "confirm" | "unconfirm";
  const after = cut(String(formData.get("after") || "").trim(), MAX.value);
  const afterExp = formData.has("after_experience") ? cut(String(formData.get("after_experience") || "").trim(), MAX.value) : null;
  const dwell = Number(formData.get("dwell_ms") || 0);
  const { data: row, error: readErr } = await supabase.from("sheet_rows").select("id, value_raw, experience_value_v1, experience_value, status, target_tag, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  // 読めなかっただけのときに「見つかりませんでした」と言わない。画面も描き直さない（描き直しでも読めないと、書きかけの欄ごと消えるため）
  if (readErr) { console.error("diverge.review read", readErr.code); return { ok: false, error: "保存できませんでした。少し待って、もう一度お試しください。" }; }
  if (!row) { revalidatePath("/sheet/diverge"); return { ok: false, error: "この組が見つかりませんでした。画面を読み込み直してください。" }; }
  // 提供価値を空にして「直して確定」を押したときは何もしない（AIの下書きが承認なしで御社の行になってしまうため）
  if (action === "fix" && !after) { revalidatePath("/sheet/diverge"); return { ok: false, error: "「御社は」を空にはできません。" }; }
  // メンバーは確定・保留・承認ができない（直すだけ。直した行は確定前の状態で残り、担当者が確定する）
  const member = isMember(profile);
  if (member && action !== "fix") { revalidatePath("/sheet/diverge"); return { ok: false, error: "承認・確定・保留は担当者が行います。" }; }
  // 画面で見ていた文と、いまの文が違う（別の画面でメンバーが直した・AIの下書きが付いた）ときは、見ていない文を承認・確定しない
  if ((action === "approve" || action === "confirm") && (nl(String(formData.get("shown") ?? "")) !== nl(row.value_raw) || nl(String(formData.get("shown_experience") ?? "")) !== nl(row.experience_value_v1))) {
    revalidatePath("/sheet/diverge");
    return { ok: false, error: "この組の文は、別の画面で先に変わっていたため、まだ何も変えていません。いま出ている文を確かめてから、もう一度押してください。" };
  }
  // 「直す」を開いているあいだに文が変わっていたら、開いた時点の文で上書きしない（待つ間に付いたAIの体験価値や、別の人の直しが、知らせなしに消えるため）
  if (action === "fix" && (movedUnder(formData.get("base"), row.value_raw, after) || (afterExp !== null && movedUnder(formData.get("base_experience"), row.experience_value_v1, afterExp)))) {
    revalidatePath("/sheet/diverge");
    const now = { value: row.value_raw ?? "", experience: row.experience_value_v1 ?? "" };
    return { ok: false, now, error: `編集欄を開いているあいだに、この組の文が変わっていたため（AIの下書きが付いた、または別の画面で直された）、まだ保存していません。\nいま保存されている文：御社は「${now.value}」　だから、お客様は「${now.experience || "（空）"}」\n御社が書き換えた欄はそのまま残し、書き換えていない欄だけ、この文に入れ替えました。もう一度押すと、上の欄の内容で保存します。` };
  }
  // メンバーが何も書き換えずに保存したときは、担当者の「確定」を外さない・AIの下書きを御社の組に変えない（承認なしで20組・30組に数えられるため）
  if (member && after === cut(nl(row.value_raw).trim(), MAX.value) && (afterExp === null || afterExp === cut(nl(row.experience_value_v1).trim(), MAX.value))) { revalidatePath("/sheet/diverge"); return { ok: false, error: NO_CHANGE }; }
  // 封（確認セッション①）：封の時点であった組は、保留にできず、直すときは理由が要る（理由と変更前後を記録）
  // 封の時点で保留・却下だった組も、承認・確定で戻せない（封をした状態を理由なしに変えない）
  const statusSealed = (action === "hold" || row.status !== "active") && (await isSealed(supabase, company.id, "sheet_rows.status", row.created_at));
  if (statusSealed && action !== "fix") { revalidatePath("/sheet/diverge"); return { ok: false, error: "確認セッション①で封をした組は、保留にしたり戻したりできません。" }; }
  let recordSeal: (() => Promise<void>) | null = null; // 封の変更の記録は、保存できたあとに書く
  if (action === "fix") {
    const { ok, record } = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [
      { column: "sheet_rows.value_raw", rowId, createdAt: row.created_at, before: row.value_raw, after },
      ...(afterExp !== null ? [{ column: "sheet_rows.experience_value_v1", rowId, createdAt: row.created_at, before: row.experience_value_v1, after: afterExp }] : []),
      // 体験価値を変えると STEP 5 の体験価値も同じ文にそろえるので、そちらの封（確認セッション②）も確かめる
      ...(afterExp !== null && afterExp !== cut(nl(row.experience_value_v1).trim(), MAX.value) ? [{ column: "sheet_rows.experience_value", rowId, createdAt: row.created_at, before: row.experience_value, after: afterExp }] : []),
    ] });
    // 画面を開いたあとに封がされたときなど、理由なしで届いたとき。別の画面へ飛ばさず（選んでいた面と書いた文を残す）、
    // 描き直して編集欄の中に「変更の理由」欄を出し、その場で知らせる（「直す」は編集欄からだけ呼ばれる）
    if (!ok) { revalidatePath("/sheet/diverge"); return { ok: false, error: "確認セッションで封をした言葉です。上の「変更の理由」を書いてから、もう一度押してください。" }; }
    recordSeal = record;
  }
  const update: Record<string, unknown> = {};
  if (action === "hold") { update.status = "held"; update.confirmed_at = null; }
  if (action === "approve") update.status = "active";
  if (action === "confirm") { update.status = "active"; update.confirmed_at = new Date().toISOString(); }
  // 承認・確定したら、AIが下書きした体験価値を御社が見たことになるので「仮説（体験価値はAI下書き）」の印を外す（20組にも数える。SQL 0050）
  if ((action === "approve" || action === "confirm") && row.target_tag === "仮説（体験価値はAI下書き）") update.target_tag = null;
  if (action === "unconfirm") update.confirmed_at = null;
  if (action === "fix" && after) {
    update.value_raw = after;
    // STEP 1 で体験価値を直したら、STEP 5 で表示する体験価値も同じにそろえる
    // 体験価値を実際に書き換えたときだけ、STEP 5 で表示する体験価値もそろえる（提供価値だけ直したときは STEP 5 の文を残す）
    if (afterExp !== null && afterExp !== cut(nl(row.experience_value_v1).trim(), MAX.value)) {
      update.experience_value_v1 = afterExp || null; update.experience_value = afterExp || null;
      // AIが下書きした体験価値を御社が書き直したら、「仮説（体験価値はAI下書き）」の印を外す（確定した行に「仮説」が残らないように）
      if (row.target_tag === "仮説（体験価値はAI下書き）") update.target_tag = null;
    }
    if (!member) {
      // 封の時点で保留・却下だった組は、文を直しても戻さず、確定にもしない（「保留」と「確定」が同時に付かないように）
      if (!statusSealed) { update.status = "active"; update.confirmed_at = new Date().toISOString(); if (row.target_tag === "仮説（体験価値はAI下書き）") update.target_tag = null; } // ボタンは「直して確定」：直した文で確定する
    } else update.confirmed_at = null; // メンバーが直した行は、担当者の確定待ち
  }
  // approving an AI draft converts it to a customer-owned row
  if (action !== "hold") update.created_by = "customer";
  // 保存できなかったとき（失敗、または1行も変わらなかった）は、できたことにしない。「直す」の編集欄は閉じず、書いた文を残す
  const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update(update).eq("id", rowId).select("id");
  if (saveErr || !saved?.length) return { ok: false, error: "保存できませんでした。少し待って、もう一度お試しください。" };
  if (recordSeal) await recordSeal();
  // 保留・却下から STEP 1 で戻した組は、STEP 2 のレビューでも「未決」に戻す（決めたまま操作ボタンが出ない行を作らない）
  if (update.status === "active" && (row.status === "held" || row.status === "dropped")) {
    await supabase.from("row_diagnoses").update({ resolved: null }).eq("row_id", rowId).in("resolved", ["held", "dropped"]);
    revalidatePath("/sheet/merge");
  }
  const reviewAction = action === "confirm" ? "approve" : action === "unconfirm" ? "hold" : action;
  await supabase.from("sheet_row_reviews").insert({
    row_id: rowId, column_key: "value_raw", action: reviewAction, before_text: row.value_raw, after_text: action === "fix" ? after : row.value_raw, reviewer_id: user.id, dwell_ms: dwell || null,
  });
  if (action === "fix" && afterExp !== null && afterExp !== cut(nl(row.experience_value_v1).trim(), MAX.value)) {
    await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "experience_value_v1", action, before_text: row.experience_value_v1, after_text: afterExp, reviewer_id: user.id });
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.review" });
  revalidatePath("/sheet/diverge");
  return { ok: true };
}

/** 提供価値が同じ文かを見るための形：主語（御社は）・空白・「、。」と、全角半角の違いを除く（「.」は除かない。「1.5時間」と「15時間」を同じにしないため） */
const sameValueKey = (s: string | null | undefined) => valueBody(s).normalize("NFKC").replace(/[\s、。]/g, "");

export async function requestDraft(formData: FormData) {
  const { supabase, company, user } = await requireStage("diverge");
  const facetIn = String(formData.get("facet") || "functional");
  const facet = (FACETS.some((f) => f.key === facetIn) ? facetIn : "functional") as FacetKey;
  const r0 = Math.trunc(Number(formData.get("round"))); const round = r0 >= 1 && r0 <= 20 ? r0 : 1;
  if (!FACETS.some((f) => f.key === facet)) return;
  const [summary, { data: rows, error: rowsErr }] = await Promise.all([
    loadProfileContext(supabase, company.id),
    // 却下した組もAIに伝える（伝えないと、いらないと決めた内容をAIがもう一度出しうる）。番号順に取り、渡す順を決めておく
    supabase.from("sheet_rows").select("value_raw, experience_value_v1, status").eq("company_id", company.id).order("seq"),
  ]);
  // 御社の内容（説明・資料・組）を読めなかったときは、AIに頼まずに知らせる
  if (!summary || rowsErr) {
    console.error("row.draft read", rowsErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "row.draft");
    revalidatePath("/sheet/diverge");
    return;
  }
  // AIへ渡るのは末尾の60件（draftRows）。使っている組・保留の組を後ろに置いて優先し、却下した組は新しいものから空きに入れる
  const known = [...(rows ?? []).filter((r) => r.status === "dropped").slice(-20), ...(rows ?? []).filter((r) => r.status !== "dropped")];
  const drafts = await aiGuard(supabase, company.id, user.id, "row.draft", () => draftRows({
    companyName: company.name,
    summary,
    facet,
    round,
    existing: known.map((r) => [r.value_raw, r.experience_value_v1].filter(Boolean).join(" → ")).filter(Boolean) as string[],
  }));
  if (!drafts) { revalidatePath("/sheet/diverge"); return; }
  // AIが1組も返さなかったときは、黙って終わらせず画面に出す（押したのに何も起きない、を起こさない）
  // すでにある組（AIに渡しきれなかった古い組・却下した組も含む）や、同じ返答の中で先に出た組と、提供価値が同じ文の案は足さない（同じ組が一覧に2つ並び、両方を承認すると20組・30組に二重に数えるため）
  const seen = new Set((rows ?? []).map((r) => sameValueKey(r.value_raw)));
  const usable = drafts.filter((d) => { const k = sameValueKey(cut(d.value.trim(), MAX.value)); return !!d.value.trim() && !seen.has(k) && !!seen.add(k); }).slice(0, 5);
  let added = 0;
  let first: number | null = null; // 足した最初の行の番号（画面のお知らせで場所を示す）
  for (const d of usable) {
    const seq = await insertRow(supabase, company.id, {
      value_raw: cut(d.value.trim(), MAX.value), experience_value_v1: (typeof d.experience === "string" && cut(d.experience.trim(), MAX.value)) || null, target: d.target ?? null, one_liner: d.one_liner ?? null, target_tag: d.source ?? null, facet, round, created_by: "ai",
    });
    if (seq !== null) { added++; first ??= seq; }
  }
  if (added > 0) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.draft", payload: { n: added, first } });
  else await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.draft.error", payload: { msg: usable.length ? "error" : "empty_rows" } });
  revalidatePath("/sheet/diverge");
  stayOnFacet(formData, facet);
}

/** 体験価値が空の行に AI の下書きを付ける（顧客が直す／承認するまで「AIの下書き」表示） */
export async function requestExperienceDrafts() {
  const { supabase, company, user } = await requireStage("diverge");
  const [summary, { data: rows, error: rowsErr }] = await Promise.all([
    loadProfileContext(supabase, company.id),
    supabase.from("sheet_rows").select("id, value_raw, target").eq("company_id", company.id).eq("status", "active").or("experience_value_v1.is.null,experience_value_v1.eq.").limit(10),
  ]);
  // 御社の内容（説明・資料・組）を読めなかったときは、AIに頼まずに知らせる
  if (!summary || rowsErr) {
    console.error("row.draft read", rowsErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "row.draft");
    revalidatePath("/sheet/diverge");
    return;
  }
  const targets = (rows ?? []).filter((r) => r.value_raw).map((r) => ({ id: r.id, value: r.value_raw as string, target: r.target }));
  // 対象が無ければAIを呼ばない（呼び出し回数の上限を無駄に使わない）
  if (!targets.length) { revalidatePath("/sheet/diverge"); return; }
  const drafts = await aiGuard(supabase, company.id, user.id, "row.draft", () => draftExperiences({ companyName: company.name, summary, rows: targets }));
  if (!drafts) { revalidatePath("/sheet/diverge"); return; }
  // 頼んだ行への下書きが1つも返らなかったときは、黙って終わらせず画面に出す
  const usable = drafts.filter((d) => d.experience.trim() && targets.some((t) => t.id === d.id));
  // お知らせの行数は、実際に下書きが入った行だけを数える（AIを待つ間に御社が書いた行、AIが同じ行を2度返した分、保存できなかった行は数えない）
  let done = 0;
  let failed = false;
  const moved = new Set<string>(); // 待つ間に提供価値が直されたため、下書きを入れなかった行
  const filled: { row_id: string; column_key: string; action: string; before_text: null; after_text: string; reviewer_id: string }[] = [];
  for (const d of usable) {
    const experience = cut(d.experience.trim(), MAX.value);
    // AIを待つ間にお客様が体験価値を書いていたら上書きしない。
    // 体験価値が空のまま確定していた行は、確定を外す（AIが書いた体験価値を御社が見て、もう一度「確定」を押すまで組に数えないため）
    // 入った数は select ではなく count で見る。「空なら」の条件（or）と select を一緒に使うと、DB の窓口（PostgREST）が 400 を返すか、保存できても 0件と返す
    const { count: upd, error } = await supabase.from("sheet_rows").update({ experience_value_v1: experience, target_tag: "仮説（体験価値はAI下書き）", confirmed_at: null }, { count: "exact" }).eq("id", d.id).eq("company_id", company.id)
      .eq("value_raw", targets.find((t) => t.id === d.id)!.value) // 待つ間に提供価値が直された行には入れない（直す前の文への体験価値なので）
      .or("experience_value_v1.is.null,experience_value_v1.eq.");
    if (error) failed = true;
    else if (upd) { done++; filled.push({ row_id: d.id, column_key: EXPERIENCE_BY_AI, action: "fix", before_text: null, after_text: experience, reviewer_id: user.id }); }
    else {
      const { data: now } = await supabase.from("sheet_rows").select("value_raw, experience_value_v1").eq("id", d.id).eq("company_id", company.id).maybeSingle();
      if (now?.value_raw && !now.experience_value_v1?.trim()) moved.add(d.id);
    }
  }
  // STEP 2 のAIのレビューのあとで付いたとき、体験価値が空だったときの指摘・案が、いまの文へのものとして残らないように、文が変わったことを残す（editedAfterReview が見る）
  if (filled.length) {
    const { error } = await supabase.from("sheet_row_reviews").insert(filled);
    if (error) console.error("row.draft review", error.code);
  }
  if (done) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.draft", payload: { n: done, kind: "experience", ...(moved.size ? { moved: moved.size } : {}) } });
  else if (!usable.length || failed) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.draft.error", payload: { msg: usable.length ? "error" : "empty" } });
  else if (moved.size) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "row.draft.error", payload: { msg: "moved" } });
  if (done) revalidatePath("/sheet/merge");
  revalidatePath("/sheet/diverge");
}
