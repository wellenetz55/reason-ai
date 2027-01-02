"use server";
import { SEAL_NEEDS_REASON, sealCheck, isSealed } from "@/server/seals";
import { isMember } from "@/lib/session";
import { MAX, cut, nl } from "@/lib/limits";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { diagnoseRows } from "@/server/diagnose";
import { aiGuard } from "@/server/aiGuard";
import { loadProfileContext } from "@/server/profile";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyOperators } from "@/server/notify";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decodeVague, type VagueEntry } from "@/lib/history";
import { editedAfterReview } from "@/server/reviewedText";
import { movedUnder, unseen } from "@/lib/editBase";

/**
 * 「まとめて絞る」が一通り終わった（レビュー済みで未対応の組が0）なら、ベレネッツに
 * 「確認セッション①の日程を決める番」のアラートを1回だけ出す。顧客側からベレネッツにボールが渡る合図。
 */
async function notifyStep2Done(supabase: SupabaseClient, companyId: string, companyName: string, status: string, userId: string) {
  if (status !== "week1_2") return;
  const [{ data: rows }, { data: diags }] = await Promise.all([
    supabase.from("sheet_rows").select("id").eq("company_id", companyId).eq("status", "active"),
    supabase.from("row_diagnoses").select("row_id, vague_score, suggestion_value, resolved, checked_at, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
  ]);
  const ids = new Set((rows ?? []).map((r) => r.id));
  const list = (diags ?? []).filter((d) => ids.has(d.row_id));
  // 残っている組がすべてレビュー済みで、未対応が0のときだけ（31組目以降が未レビューのまま通知しない）
  if (list.length === 0 || list.length < ids.size) return;
  // 画面（page.tsx）の「未対応」と同じ数え方：見直しのために戻した組（点数0・前の案あり）も未対応
  const open = list.filter((d) => d.resolved == null && (d.vague_score >= 1 || !!d.suggestion_value)).length;
  if (open > 0) return;
  const admin = createAdminClient();
  // 確認セッション①がもう登録されていれば、ボールはすでにベレネッツが受け取っている（見直しのたびに通知し直さない）
  const { count: s1 } = await admin.from("company_meetings").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("kind", "session1");
  if ((s1 ?? 0) > 0) return;
  const { data: existing } = await admin.from("alerts").select("id").eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "step2_done" }).limit(1).maybeSingle();
  if (existing) return;
  await admin.from("alerts").insert({ company_id: companyId, kind: "escalation", payload: { type: "step2_done", by: userId } });
  await notifyOperators({ subject: `${companyName} が「まとめて絞る」を終えました（確認セッション①の日程を）`, lines: [`${companyName} の担当者が STEP 2「まとめて絞る」のレビューを終え、すべての組を決めました。`, "次はベレネッツの番です。確認セッション①の日程を決め、管理画面の面談に登録してください（登録すると顧客画面に日程が出ます）。"], path: `/admin/${companyId}` });
}


/** 前に出た言い直し案の履歴に、いまの案（提供価値＋体験価値）を足して最新5件にする */
function histWithCurrent(raw: unknown, value: string | null | undefined, experience: string | null | undefined): VagueEntry[] {
  const list = (Array.isArray(raw) ? raw : []).map(decodeVague).filter((x): x is VagueEntry => !!x);
  return [...list, ...(value ? [{ v: value, e: experience ?? null }] : [])].slice(-5);
}

/** ふわっと診断を AI に頼む（active な行、最大30組） */
export async function runVagueCheck() {
  const { supabase, company, user } = await requireStage("merge");
  // レビューの時刻は、文を読んだ時刻で残す（AIの答えが返った時刻にすると、待つ間に直された文が「レビューのあとで直された」と見分けられず、古い文への指摘や案がいまの文へのものとして出るため）
  const readAt = new Date().toISOString();
  const [summary, { data: rows, error: rowsErr }, { data: prevDiags, error: prevErr }] = await Promise.all([
    loadProfileContext(supabase, company.id),
    supabase.from("sheet_rows").select("id, value_raw, experience_value_v1, target").eq("company_id", company.id).eq("status", "active").order("seq"),
    supabase.from("row_diagnoses").select("row_id, vague_score, suggestion_value, suggestion_experience, resolved, redraft_history, checked_at, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id),
  ]);
  // 御社の説明・いまの組か、これまでのレビュー・決定を読めなかったときは進めない（まだ一度もレビューしていないものとして扱い、「問題なし」の組まで送り直し、前の案の履歴も消してしまうため）
  if (!summary || rowsErr || prevErr) {
    console.error("vague_check.run read", rowsErr?.code, prevErr?.code);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.run.error", payload: { msg: "review_read" } });
    revalidatePath("/sheet/merge");
    return;
  }
  // すでに決めた組（決定・初期案のまま・保留）と、AIが「このままで通用する」と判断済みの組はもう一度レビューしない。
  // まだ一度もレビューしていない組を先に回す（組が30を超えても、全組が必ず一度はレビューされる）
  const prevBy = new Map((prevDiags ?? []).map((d) => [d.row_id as string, d]));
  const okForm = (id: string) => { const p = prevBy.get(id); return !!p && p.resolved == null && Number(p.vague_score) === 0 && !p.suggestion_value; };
  // AIが「このままで通用する」としたあとで STEP 1 などで文が直された組は、AIがいまの文を見ていないので、もう一度送る
  const okRows = (rows ?? []).filter((r) => okForm(r.id));
  const editedOk = okRows.length ? await editedAfterReview(supabase, okRows, okRows.map((r) => { const p = prevBy.get(r.id)!; return { row_id: r.id as string, checked_at: p.checked_at as string, resolved: null }; })) : new Set<string>();
  const aiOk = (id: string) => okForm(id) && !editedOk.has(id);
  const pending = (rows ?? []).filter((r) => r.value_raw && !["accepted", "kept", "held", "dropped"].includes(String(prevBy.get(r.id)?.resolved ?? "")) && !aiOk(r.id));
  const ordered = [...pending.filter((r) => !prevBy.has(r.id)), ...pending.filter((r) => editedOk.has(r.id)), ...pending.filter((r) => prevBy.has(r.id) && !editedOk.has(r.id))];
  const targets = ordered.map((r) => {
    const p = prevBy.get(r.id);
    const hist = histWithCurrent(p?.redraft_history, p?.suggestion_value as string | null, p?.suggestion_experience as string | null);
    return { id: r.id, value: r.value_raw as string, experience: r.experience_value_v1, target: r.target, avoid: hist.map((h) => h.v), hist };
  }).slice(0, 30); // 未決の組から30組ずつ（先に絞ってから30件。31組目以降も次の実行でレビューされる）
  if (!targets.length) { revalidatePath("/sheet/merge"); return; }
  const results = await aiGuard(supabase, company.id, user.id, "vague_check.run", () => diagnoseRows({ companyName: company.name, summary, rows: targets.map((t) => ({ id: t.id, value: t.value, experience: t.experience, target: t.target, avoid: t.avoid })) }));
  if (!results) { revalidatePath("/sheet/merge"); return; }
  // AIを待つ間（数十秒〜数分）に、別の人・別のタブが決めた組や文を直した組には、結果を書かない
  //（書くと、決定が「未決」に戻り、直した文に古い文への言い直し案が付く）
  const [{ data: nowRows }, { data: nowDiags }] = await Promise.all([
    supabase.from("sheet_rows").select("id, value_raw, status").eq("company_id", company.id).in("id", targets.map((t) => t.id)),
    supabase.from("row_diagnoses").select("row_id, resolved").in("row_id", targets.map((t) => t.id)),
  ]);
  const nowDecided = new Set((nowDiags ?? []).filter((d) => d.resolved != null).map((d) => d.row_id as string));
  const sent = new Map(targets.map((t) => [t.id, t.value]));
  // 読み直しに失敗したときは、これまでどおり返ってきた結果を書く（レビューの結果を黙って捨てない）
  const ids = !nowRows || !nowDiags ? new Set(targets.map((t) => t.id)) : new Set(nowRows.filter((r) => r.status === "active" && !nowDecided.has(r.id) && nl(r.value_raw) === nl(sent.get(r.id))).map((r) => r.id as string));
  const returned = results.filter((d) => sent.has(d.id)).length;
  // 点数0（具体的）のときは、AIが案を付けてきても保存しない（案は1以上のときだけ、とAIに頼んでいる。0点で案が残ると「見直しのために戻した組」と同じ形になる）
  const upserts = results.filter((d) => ids.has(d.id)).map((d) => {
    const score = Math.max(0, Math.min(3, Number(d.vague_score) || 0));
    const zero = d.vague_score === 0; // AIが0点とはっきり返したときだけ（点数が抜けていたときは、これまでどおり案を残す）
    return {
      row_id: d.id, vague_score: score, issues: (d.issues ?? []).slice(0, 3),
      suggestion_value: zero ? null : d.suggestion_value || null, suggestion_experience: zero ? null : d.suggestion_experience || null, resolved: null, checked_at: readAt,
      redraft_history: targets.find((t) => t.id === d.id)?.hist ?? [],
    };
  });
  if (upserts.length) {
    const { error: saveErr } = await supabase.from("row_diagnoses").upsert(upserts, { onConflict: "row_id" });
    // 結果を保存できなかったときは、レビューできたことにしない（長く待ったあと、何も変わらず理由も出ない、を避ける）
    if (saveErr) {
      console.error("vague_check.run save", saveErr.code, saveErr.message);
      await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.run.error", payload: { msg: "review_save" } });
      revalidatePath("/sheet/merge");
      return;
    }
  }
  // AIが1組も返さなかった（空の配列・別のidだけ）ときは、成功にせず知らせる（押したのに何も起きない、を避ける）
  // AIは返したが、待つ間にすべて決められていた・直されていたときも、失敗とは出さない
  if (upserts.length || returned) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.run", payload: { n: upserts.length, clear: upserts.filter((u) => u.vague_score === 0 && !u.suggestion_value).length, asked: targets.length, left: targets.filter((t) => ids.has(t.id) && !results.some((d) => d.id === t.id)).length } });
  else await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.run.error", payload: { msg: "empty_review" } });
  await notifyStep2Done(supabase, company.id, company.name, company.status, user.id);
  revalidatePath("/sheet/merge");
  revalidatePath("/sheet/diverge");
}

/** moved：組が別の状態に変わり、押した場所（編集欄）が一覧から消えるとき。now：開いているあいだに文が変わっていて保存しなかったとき、いま保存されている文 */
/** fresh：「この組だけAIに頼む」で、新しい案が入ったとき */
type Result = { ok: boolean; error?: string; /** できたことの文（画面の下に出す） */ done?: string; moved?: boolean; fresh?: boolean; now?: { v: string; e: string } };
const NOT_SAVED = "保存できませんでした。少し待って、もう一度お試しください。";
/** 読み書きに失敗したとき：画面は描き直さない（描き直しでも読めないと、開いている編集欄ごと消えるため） */
const NOT_RESTORED: Result = { ok: false, error: "案を戻せませんでした。少し待って、もう一度お試しください。" };
const NOT_FOUND = "この組が見つかりませんでした。画面を読み込み直してください。";
/** できなかった操作の終わり方：画面を描き直し（送信中の表示を残さない）、理由を返す */
const failed = (error: string): Result => { revalidatePath("/sheet/merge"); return { ok: false, error }; };

/** 言い直し案を採用する／そのままでよいとする／保留／却下。結果を返し、できなかったときは理由を出す（「一部自社で直す」では編集欄を閉じない） */
export async function resolveDiagnosisWithResult(formData: FormData): Promise<Result> { return doResolveDiagnosis(formData); }

async function doResolveDiagnosis(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("merge");
  const fail = failed;
  if (isMember(profile)) return fail("決定・保留・却下は担当者が行います。"); // 決定・却下・保留・戻すは担当者だけ
  const rowId = String(formData.get("row_id"));
  const action = String(formData.get("action")); // accept | keep | hold | drop
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, value_raw, experience_value_v1, experience_value, status, created_at, created_by, target_tag").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  const { data: d0, error: d0Err } = await supabase.from("row_diagnoses").select("*").eq("row_id", rowId).maybeSingle();
  if (!row && !rowErr) return fail(NOT_FOUND);
  // 組を読めなかっただけのときは「見つかりません」と言わない。画面も描き直さない（描き直しでも読めないと、書きかけの欄ごと消えるため）
  // レビューの記録を読めなかったときは進めない（記録が無い組として扱い、AIの案や、別の画面で先に決めた内容を上書きしてしまうため）
  if (rowErr || !row || d0Err) { console.error("vague_check.resolve read", rowErr?.code, d0Err?.code); return { ok: false, error: NOT_SAVED }; }
  // 別の画面で先に決めた・保留・却下した組を、古い画面のボタンで上書きしない（決め直すときは「もう一度見直す」「戻す」から）
  if (row.status !== "active" || (d0 as { resolved?: string | null } | null)?.resolved != null) return { ...fail("この組は、別の画面で先に決められていたため、保存していません。いま出ている内容を確かめてください。"), moved: true };
  // 「一部自社で直す」で提供価値の欄を空（空白だけ）にして送られたときは、何も変えない。
  // AIの案に置き換えて決定にしない。下でレビュー行を作る前に止める（作ると「AIは問題なし」と同じ形の行が残るため）
  const fAfter = formData.get("after");
  if (action === "accept" && fAfter != null && !nl(String(fAfter)).trim()) return fail("「御社は」を空にはできません。");
  // 画面で見ていた文が、別の画面（STEP 1 の「直す」など）で変わっていたら、見ていない文を上書きしない・決めない。封の理由を確かめる前に見る
  const now = { v: row.value_raw ?? "", e: row.experience_value_v1 ?? "" };
  if (formData.get("editing")) {
    const e1 = nl(String(formData.get("after_experience") ?? "")).trim();
    // 体験価値を空で送ると元の文のままになるので、空のときは「お客様は」の変化では止めない
    if (movedUnder(formData.get("base_v"), now.v, cut(String(fAfter ?? "").trim(), MAX.value)) || (e1 && movedUnder(formData.get("base_e"), now.e, cut(e1, MAX.value))))
      return { ...fail(`編集欄を開いているあいだに、この組の文が別の画面で変わっていたため、まだ保存していません。\nいま保存されている文：御社は「${now.v}」　だから、お客様は「${now.e || "（空）"}」\n上の欄の文はそのまま残しています（元の文のままだった欄だけ、いまの文に入れ替えました）。もう一度押すと、上の欄の内容で決定します。`), now };
  } else if (unseen(formData.get("base_v"), now.v) || unseen(formData.get("base_e"), now.e)) {
    return fail(`この組の文は、別の画面で先に変わっていたため、まだ何も変えていません。\nいまの文：御社は「${now.v}」　だから、お客様は「${now.e || "（空）"}」\nいまの文を確かめてから、もう一度お選びください。`);
  }
  // 辞書の印だけでAIのレビュー行が無い組でも決められるよう、レビュー行が無ければ、決めるときに作る。
  // 行の保存が済んでから作る（先に作ると、保存に失敗したとき「AIは問題なし」と同じ形の行だけが残り、組が一覧から外れるため）
  const d = d0 as { suggestion_value?: string | null; suggestion_experience?: string | null } | null;
  // 戻り値 false = 記録できなかった（失敗、または1行も変わらなかった）
  const setResolved = async (patch: Record<string, unknown>): Promise<boolean> => {
    const { data: done, error } = d0
      ? await supabase.from("row_diagnoses").update(patch).eq("row_id", rowId).select("row_id")
      : await supabase.from("row_diagnoses").upsert({ row_id: rowId, vague_score: 0, issues: [], suggestion_value: null, suggestion_experience: null, checked_at: new Date().toISOString(), ...patch }, { onConflict: "row_id" }).select("row_id");
    if (error) console.error("vague_check.resolve save", error.code, error.message);
    return !error && !!done?.length;
  };
  // 封（確認セッション①）：封の時点であった組は、保留・却下にできず、言葉を変えるときは理由が要る
  if ((action === "hold" || action === "drop") && (await isSealed(supabase, company.id, "sheet_rows.status", row.created_at))) return fail("確認セッション①で封をした組は、保留・却下にできません。");
  if (action === "accept") {
    const after = cut(nl(String(fAfter ?? d?.suggestion_value ?? "")).trim(), MAX.value);
    // 体験価値の欄を空にして送られたときは、元の文のままにする（AIの案に置き換えない）。欄そのものが無い送信だけ、AIの案を使う
    const fExp = formData.get("after_experience");
    const expIn = fExp == null ? String(d?.suggestion_experience || row.experience_value_v1 || "") : nl(String(fExp)).trim() ? String(fExp) : String(row.experience_value_v1 || "");
    const afterExp = cut(nl(expIn).trim(), MAX.value);
    if (!after) return fail("「御社は」を空にはできません。");
    const { ok, record: recordSeal } = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [
      { column: "sheet_rows.value_raw", rowId, createdAt: row.created_at, before: row.value_raw, after },
      { column: "sheet_rows.experience_value_v1", rowId, createdAt: row.created_at, before: row.experience_value_v1, after: afterExp },
      ...(afterExp !== cut(nl(row.experience_value_v1).trim(), MAX.value) ? [{ column: "sheet_rows.experience_value", rowId, createdAt: row.created_at, before: row.experience_value, after: afterExp }] : []),
    ] });
    if (!ok) return fail(SEAL_NEEDS_REASON);
    const expChanged = afterExp !== cut(nl(row.experience_value_v1).trim(), MAX.value); // 保存済みの側も、入力と同じ形（前後の空白なし・上限の長さ）にそろえて比べる
    // 文を保存できなかったとき（失敗、または1行も変わらなかった）は、決定にしない（元の文のまま「決めた組」へ移り、書いた文が消えるため）
    const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update({ value_raw: after, experience_value_v1: afterExp || null, ...(expChanged ? { experience_value: afterExp || null } : {}), created_by: "customer" }).eq("id", rowId).select("id");
    if (saveErr || !saved?.length) return { ok: false, error: NOT_SAVED };
    await recordSeal(); // 封の変更の記録は、保存できたあとに書く
    // 御社が見て決めた組なので、「仮説（体験価値はAI下書き）」の印は外す（20組の数え方。SQL 0050）
    await supabase.from("sheet_rows").update({ target_tag: null }).eq("id", rowId).eq("target_tag", "仮説（体験価値はAI下書き）");
    // 変わった欄だけを1件ずつ（どちらも同じ文のまま決めたときは、これまでどおり提供価値の1件）
    if (!expChanged || after !== cut(nl(row.value_raw).trim(), MAX.value)) await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "value_raw", action: "fix", before_text: row.value_raw, after_text: after, reviewer_id: user.id });
    // 体験価値だけを書き直したときも記録する（残さないと、管理画面では「修正が句読点程度」、見直しで戻したあとは「AIが問題なしとした文」と取り違える）
    if (expChanged) await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "experience_value_v1", action: "fix", before_text: row.experience_value_v1, after_text: afterExp, reviewer_id: user.id });
    if (!(await setResolved({ resolved: "accepted", vague_score: 0 }))) { revalidatePath("/sheet/diverge"); return fail("文は保存しましたが、「決めた組」に移せませんでした。少し待って、もう一度押してください。"); }
  } else if (action === "drop") {
    // 却下：行は消さず status=dropped（組数からも外れる）。「却下した組」から戻せる
    // 行を却下にできなかったときは、レビューの側だけ「却下」にしない（使っている組のまま、操作ボタンの無い行が残るため）
    const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update({ status: "dropped", confirmed_at: null }).eq("id", rowId).select("id");
    if (saveErr || !saved?.length) return fail(NOT_SAVED);
    await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "value_raw", action: "hold", before_text: row.value_raw, after_text: "", reviewer_id: user.id });
    await setResolved({ resolved: "dropped" });
  } else if (action === "hold") {
    // 行を保留にできなかったときは、レビューの側だけ「保留」にしない（使っている組のまま、この画面のどこにも出なくなるため）
    const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update({ status: "held", confirmed_at: null }).eq("id", rowId).select("id");
    if (saveErr || !saved?.length) return fail(NOT_SAVED);
    await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "value_raw", action: "hold", before_text: row.value_raw, after_text: row.value_raw, reviewer_id: user.id });
    await setResolved({ resolved: "held" });
  } else {
    // いまの文のまま決めるのも、御社がその文を見て受け入れること（STEP 1 の「承認」と同じ）。AIが下書きした組は御社の組にし、印も外す。
    // 外さないと、決めた組なのに STEP 1 で「AIの下書き」「承認してください」と出続け、20組・30組の数にも入らない
    const aiExp = row.target_tag === "仮説（体験価値はAI下書き）";
    if (row.created_by === "ai" || aiExp) {
      const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update({ created_by: "customer", ...(aiExp ? { target_tag: null } : {}) }).eq("id", rowId).select("id");
      if (saveErr || !saved?.length) return fail(NOT_SAVED);
    }
    if (!(await setResolved({ resolved: "kept" }))) return fail(NOT_SAVED);
  }
  revalidatePath("/sheet/merge");
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.resolve" });
  await notifyStep2Done(supabase, company.id, company.name, company.status, user.id);
  revalidatePath("/sheet/diverge");
  return { ok: true };
}

/** この組だけ、AIに別の言い直し案を出してもらう（前の案と同じにならないように伝える） */
export async function redraftDiagnosis(formData: FormData): Promise<Result> {
  const { supabase, company, user } = await requireStage("merge");
  const rowId = String(formData.get("row_id"));
  const readAt = new Date().toISOString(); // 文を読んだ時刻（runVagueCheck と同じ理由で、レビューの時刻はこれで残す）
  const [summary, { data: row, error: rowErr }, { data: d, error: dErr }] = await Promise.all([
    loadProfileContext(supabase, company.id),
    supabase.from("sheet_rows").select("id, value_raw, experience_value_v1, target, status").eq("id", rowId).eq("company_id", company.id).maybeSingle(),
    supabase.from("row_diagnoses").select("suggestion_value, suggestion_experience, redraft_history, checked_at, resolved, vague_score").eq("row_id", rowId).maybeSingle(),
  ]);
  if (!row?.value_raw && !rowErr) return failed(NOT_FOUND);
  // 御社の説明・組・レビューの記録を読めなかったときは、AIに頼まない（記録が無い組として扱い、決めた組を「未決」に戻し、前の案の履歴も消してしまうため）
  if (dErr || rowErr || !row || !summary) { console.error("vague_check.redraft read", dErr?.code, rowErr?.code); return failed("いまの内容を読み込めなかったため、AIに頼んでいません。少し待って、もう一度お試しください。"); }
  // 開いたままの画面で、先に決められていた・外されていた組は、AIに頼む前に知らせる（1分ほど待たせたうえで案を捨て、AIの回数も使ってしまうため）
  if (row.status !== "active") return failed("この組は、別の画面で先に保留か却下になっていたため、AIに頼んでいません。");
  if (d?.resolved != null) return failed("この組は、別の画面で先に決められていたため、AIに頼んでいません。下の「決めた組」で、決めた内容を確かめてください。");
  // 前のレビューのあとで文が直されていた組か（そのときの案は、直す前の文へのもの）
  const edited = d && Number(d.vague_score) >= 1 ? (await editedAfterReview(supabase, [row], [{ row_id: row.id, checked_at: d.checked_at as string, resolved: d.resolved as string | null }])).has(row.id) : false;
  const prev = histWithCurrent(d?.redraft_history, d?.suggestion_value as string | null, d?.suggestion_experience as string | null);
  const results = await aiGuard(supabase, company.id, user.id, "vague_check.redraft", () => diagnoseRows({ companyName: company.name, summary, rows: [{ id: row.id, value: row.value_raw as string, experience: row.experience_value_v1, target: row.target, avoid: prev.map((h) => h.v) }] }));
  const r = results?.find((x) => x.id === row.id);
  if (!r) {
    // AIは答えたが、この組の案が入っていなかったときも知らせる（AIの失敗そのものは aiGuard が記録している）
    if (results) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.redraft.error", payload: { msg: "empty_review" } });
    revalidatePath("/sheet/merge");
    return { ok: true }; // 理由は、その組の下に出る（redraftError）
  }
  // AIが新しい案を返さなかったとき（案を省いた・いま出ている案と同じ文を返した）は、待ったのに何も変わらない理由を知らせる
  const sameText = (a: unknown, b: unknown) => nl(String(a ?? "")).trim() === nl(String(b ?? "")).trim();
  const current = !edited && d?.suggestion_value ? d : null; // いまの文に出ている案（直す前の文への案は数えない）
  const isNew = current
    ? !!r.suggestion_value && (!sameText(r.suggestion_value, current.suggestion_value) || (!!r.suggestion_experience && !sameText(r.suggestion_experience, current.suggestion_experience)))
    : !!r.suggestion_value;
  const noNew = "AIに頼みましたが、新しい言い直し案は出ませんでした。";
  // いまの案があるときは、何も書き換えない（書くと、いま出ている案と同じものが「前に出た案」にも重なって入るため）
  if (!isNew && current) return failed(`${noNew}\nいま出ている案は、そのまま残しています。`);
  // 文が直されていた組は、AIが案を返さなくても、直す前の文への案を引き継がない（古い案が「AIの言い直し案」として残るため）
  const rec = {
    row_id: row.id, vague_score: Math.max(1, Math.min(3, Number(r.vague_score) || 1)), issues: (r.issues ?? []).slice(0, 3),
    // 新しい案に体験価値が無いときは、前の案の体験価値を付けない（別の提供価値に付いていた体験価値と組になり、そのまま決まるため）。空なら、いまの体験価値のまま決まる
    suggestion_value: r.suggestion_value || (edited ? null : d?.suggestion_value) || null, suggestion_experience: r.suggestion_value ? r.suggestion_experience || null : (edited ? null : d?.suggestion_experience) || null,
    resolved: null, checked_at: readAt,
  };
  // AIを待つ間（1分ほど）に、別の画面で決めた・文を直した・別の案が入ったことがあるので、書く直前に読み直す
  const [{ data: nowRow, error: nowRowErr }, { data: now, error: nowErr }] = await Promise.all([
    supabase.from("sheet_rows").select("value_raw, status").eq("id", row.id).maybeSingle(),
    supabase.from("row_diagnoses").select("suggestion_value, suggestion_experience, redraft_history, resolved").eq("row_id", row.id).maybeSingle(),
  ]);
  if (nowErr || nowRowErr || !nowRow) return failed(NOT_SAVED);
  if (now?.resolved == null) {
    // STEP 1 の「保留」は、レビューの記録には残らない。一覧から外れた組に「案が入りました」と出さない
    if (nowRow.status !== "active") return failed("AIを待つ間に、この組は別の画面で保留か却下になっていたため、AIの案は入れていません。");
    // 直す前の文への案は入れない
    if (nl(nowRow.value_raw) !== nl(row.value_raw)) return failed("AIを待つ間に、この組の文が別の画面で変わっていたため、AIの案は入れていません。いまの文でよければ、もう一度お試しください。");
    // こちらに新しい案が無いときは、待つ間に別の画面で入った案を消さない
    if (!isNew && now?.suggestion_value && !sameText(now.suggestion_value, d?.suggestion_value)) return failed(`${noNew}\nこの組の文は変えていません。`);
  }
  // 待つ間に入った案も「前に出た案」に残す
  const fresh = { ...rec, redraft_history: histWithCurrent(now?.redraft_history, now?.suggestion_value as string | null, now?.suggestion_experience as string | null) };
  // 決定を「未決」に戻さない：記録があれば未決のときだけ書き、無ければ新しく足す（その間に記録ができていたら足さない）
  const { data: saved, error: saveErr } = now
    ? await supabase.from("row_diagnoses").update(fresh).eq("row_id", row.id).is("resolved", null).select("row_id")
    : await supabase.from("row_diagnoses").upsert(fresh, { onConflict: "row_id", ignoreDuplicates: true }).select("row_id");
  // 保存できなかったときは、案を出したことにしない（操作の記録も残さない）
  if (saveErr) return failed(NOT_SAVED);
  if (!saved?.length) return failed("AIを待つ間に、この組は別の画面で先に決められていました。AIの案は入れていません。");
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.redraft", payload: { row_id: row.id } });
  if (!isNew) return failed(`${noNew}\nこの組の文は変えていません。`);
  revalidatePath("/sheet/merge");
  return { ok: true, fresh: true };
}

/** 決めた組をもう一度ふわっと診断の一覧に戻す（決定した言葉はそのまま。保留にしていた行は戻さない） */
export async function reopenDiagnosis(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("merge");
  if (isMember(profile)) return failed("決めた組・却下した組を戻す操作は、担当者が行います。"); // 決定・却下・保留・戻すは担当者だけ
  const rowId = String(formData.get("row_id"));
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, status, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (rowErr) { console.error("vague_check.reopen read", rowErr.code); return { ok: false, error: NOT_SAVED }; } // 読めなかっただけのときに「見つかりませんでした」と言わない
  if (!row) return failed(NOT_FOUND);
  // 封の時点で外していた・保留だった組は戻せない（封をした状態を変えることになる）
  if (row.status !== "active" && (await isSealed(supabase, company.id, "sheet_rows.status", row.created_at))) return failed("確認セッション①で封をした時点で外していた組は、戻せません。");
  // 却下・保留から戻すときは行を active に戻す
  // 保存できなかったとき（失敗、または1行も変わらなかった）は、戻したことにしない（操作の記録も残さない）
  // レビューの側を先に「未決」に戻す（逆の順だと、途中で失敗したとき「却下した組」から消えて、押し直すボタンが無くなるため）
  const { error: openErr } = await supabase.from("row_diagnoses").update({ resolved: null }).eq("row_id", rowId);
  if (openErr) return failed(NOT_SAVED);
  if (row.status === "dropped" || row.status === "held") {
    const { data: saved, error } = await supabase.from("sheet_rows").update({ status: "active" }).eq("id", rowId).select("id");
    if (error || !saved?.length) return failed(NOT_SAVED);
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.reopen", payload: { row_id: rowId } });
  revalidatePath("/sheet/merge");
  return { ok: true };
}

/** 前に出た言い直し案の1つを、いまの案に戻す（まだ決定はしない。いまの案は履歴に回す） */
export async function restoreDiagnosis(formData: FormData): Promise<Result> {
  const { supabase, company, user } = await requireStage("merge");
  const rowId = String(formData.get("row_id"));
  // 位置ではなく中身で探す（別のタブで別案を頼むと履歴の並びがずれるため）
  const wantV = nl(String(formData.get("v") ?? ""));
  const wantE = nl(String(formData.get("e") ?? ""));
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("id, seq, status").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (rowErr) return NOT_RESTORED;
  if (!row) return failed(NOT_FOUND);
  if (row.status !== "active") return failed("この組は、別の画面で先に保留か却下になっていたため、案は入れ替えていません。");
  const { data: d, error: dErr } = await supabase.from("row_diagnoses").select("suggestion_value, suggestion_experience, redraft_history").eq("row_id", rowId).maybeSingle();
  if (dErr) return NOT_RESTORED; // 読めなかっただけのときに「別の画面で変わっていた」と言わない
  const list = (Array.isArray(d?.redraft_history) ? d!.redraft_history : []).map(decodeVague).filter((x): x is VagueEntry => !!x);
  let idx = -1;
  list.forEach((x, i) => { if (nl(x.v) === wantV && nl(x.e) === wantE) idx = i; });
  if (!wantV || idx < 0) return failed("この案は、別の画面で先に変わっていました。いま出ている案を確かめてから、もう一度お選びください。");
  const picked = list[idx];
  list.splice(idx, 1);
  if (d?.suggestion_value) list.push({ v: d.suggestion_value as string, e: (d.suggestion_experience as string | null) ?? null });
  // 決めたあとの古い画面からは戻さない（1行も変わらなかったときも、戻したことにしない）
  const { data: saved, error } = await supabase.from("row_diagnoses").update({ suggestion_value: picked.v, suggestion_experience: picked.e, redraft_history: list.slice(-5) }).eq("row_id", rowId).is("resolved", null).select("row_id");
  if (error) return NOT_RESTORED;
  if (!saved?.length) return failed("この組は、別の画面で先に決められていました。");
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "vague_check.restore", payload: { row_id: rowId } });
  revalidatePath("/sheet/merge");
  // 案は一覧の上のほうで入れ替わり、押した場所では変わったことが分かりにくいので、何が起きたかを知らせる
  return { ok: true, done: `No.${row.seq} のAIの案を、選んだ案に入れ替えました（まだ決めていません）。${d?.suggestion_value ? "いままで出ていた案は、「前に出た案から選ぶ」に残っています。" : ""}` };
}

