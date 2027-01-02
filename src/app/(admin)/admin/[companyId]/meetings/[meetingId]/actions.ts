"use server";
import { revalidatePath } from "next/cache";
import { requireOperator } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { readTranscript, MAX_TRANSCRIPT } from "@/server/transcript";
import { q } from "@/lib/limits";
import { advanceAfterMeeting } from "@/server/statusAdvance";
import type { DiagnosisSaved } from "@/components/DiagnosisForm";

const HELD_FAILED = "ただし、「実施済」にはできませんでした（会社の状態も進めていません）。少し待って、もう一度「保存して、実施済にする」を押してください。";
const ADVANCED = "面談を実施済にしました。プログラムの状態を次へ進めたので、お客様側に次のステップが開きます。";
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

/** 面談の記録を保存（書き起こし・外すも同じフォームで1回で。入力中の内容が消えないように）。できなかったときは理由を返す（別の画面へ送ると、書いた文が欄から消えるため） */
export async function saveMeetingRecord(formData: FormData): Promise<DiagnosisSaved> {
  const { supabase, user } = await requireOperator();
  const companyId = s(formData, "company_id");
  const meetingId = s(formData, "meeting_id");
  const admin = createAdminClient();
  const path = `/admin/${companyId}/meetings/${meetingId}`;
  const [{ data: m, error: mErr }, { data: cur, error: curErr }] = await Promise.all([
    admin.from("company_meetings").select("id, company_id, kind").eq("id", meetingId).eq("company_id", companyId).maybeSingle(),
    admin.from("meeting_records").select("updated_at").eq("meeting_id", meetingId).maybeSingle(),
  ]);
  if (mErr || curErr) { console.error("saveMeetingRecord.read", mErr?.code, curErr?.code); return { ok: false, error: `いまの記録を読み込めなかったため、まだ保存していません（書いた文は残しています）。${["42P01", "PGRST205"].includes(curErr?.code ?? "") ? "SQL 0026 が未実行の可能性があります。" : "少し待って、もう一度お試しください。"}` }; }
  if (!m) return { ok: false, error: "この面談が見つからないため、保存していません（別の画面で消された可能性があります）。書いた文は残しているので、必要なら写しておいてください。" };
  // 画面を開いたあとに、別の画面での保存で内容が変わっていたら、古い欄の内容（空の欄も）で丸ごと上書きしない（聞き取りが消えるため）
  const base = formData.get("base");
  const at = (v: unknown) => new Date(String(v ?? "") || 0).getTime();
  if (!cur && base) {
    revalidatePath(path);
    return { ok: false, base: "", error: "この画面を開いたあとに、面談の記録が消されていたため、まだ保存していません。書いた文は欄に残しています（欄に手を付けていなかったときは、空に戻しました）。\nもう一度保存を押すと、この画面の欄の内容で新しく保存します。" };
  }
  if (cur && base !== null && at(base) !== at(cur.updated_at)) {
    revalidatePath(path);
    return { ok: false, base: cur.updated_at, error: "この画面を開いたあとに、面談の記録が別の画面で保存されていたため、まだ保存していません。書いた文は欄に残しています（欄に手を付けていなかったときは、いまの内容に入れ替えました）。\nいま保存されている内容は、この画面を別のタブで開くと確かめられます。もう一度保存を押すと、いまの内容を、この画面の欄の内容で置き換えます（空の欄は空になります）。" };
  }

  const savedAt = new Date().toISOString();
  const patch: Record<string, unknown> = {
    meeting_id: meetingId, company_id: companyId,
    attendees: s(formData, "attendees") || null,
    one_liner: s(formData, "one_liner") || null,
    notes: s(formData, "notes") || null,
    memo: s(formData, "memo") || null,
    pairs_text: s(formData, "pairs_text") || null,
    updated_by: user.id, updated_at: savedAt,
  };
  const removing = formData.get("remove_transcript") === "1";
  const tr = removing ? null : await readTranscript(formData);
  if (removing) { patch.transcript = null; patch.transcript_name = null; }
  if (tr && "text" in tr) { patch.transcript = q(tr.text, MAX_TRANSCRIPT); patch.transcript_name = tr.name; }
  const { error } = await admin.from("meeting_records").upsert(patch, { onConflict: "meeting_id" });
  // 何も保存していないので画面は描き直さない（描き直しの読み取りも失敗すると、欄ごと「読み込めませんでした」に替わり、書いた文が消える）
  if (error) { return { ok: false, error: `保存できませんでした（書いた文は欄に残しています）：${error.message}` }; }
  let advanced = false;
  let heldFailed = false;
  if (formData.get("held") === "1") {
    const { data: held, error: heldErr } = await admin.from("company_meetings").update({ held_at: new Date().toISOString() }).eq("id", meetingId).select("id");
    // 実施済みにできていないのに、要対応を済みにしたり会社の状態を進めたりしない
    heldFailed = !!heldErr || !held?.length;
    if (heldFailed) console.error("saveMeetingRecord.held", heldErr?.message ?? "no row");
    // 実施済みにしたら、この種類の「日程が選ばれました（URLを入れる）」は済み
    if (!heldFailed) await admin.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "meeting_chosen", kind: m.kind });
    if (!heldFailed) advanced = !!(await advanceAfterMeeting(admin, companyId, m.kind));
  }
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.meeting.record", payload: { meeting_id: meetingId, kind: m.kind, transcript: !!(tr && "text" in tr) } });
  revalidatePath(`/admin/${companyId}`);
  revalidatePath(`/admin/${companyId}/meetings/${meetingId}`);
  revalidatePath("/", "layout");
  if (tr && "error" in tr) return { ok: true, base: savedAt, kept: `記録は保存しました。${heldFailed ? HELD_FAILED : advanced ? ADVANCED : ""}${tr.error}` };
  if (heldFailed) return { ok: true, base: savedAt, warn: `記録は保存しました。${HELD_FAILED}` };
  const held = formData.get("held") === "1";
  return { ok: true, base: savedAt, done: advanced ? `記録を保存しました。${ADVANCED}` : held ? "記録を保存し、面談を実施済にしました。" : removing ? "記録を保存し、書き起こしを外しました。" : tr ? "記録と書き起こしを保存しました。次のAI下書きから使われます。" : "保存しました。次のAI下書きから使われます。" };
}

/**
 * 「その場で作った組」を提供価値シートの行として入れる。1行1組、「提供価値｜体験価値」（｜ または | で区切る。体験価値は無くてもよい）。
 * created_by は operator。facet は functional、round 1。二重に入れないよう、同じ提供価値がすでにあれば飛ばす。
 */
export async function importPairs(formData: FormData): Promise<{ ok: boolean; error?: string; done?: string }> {
  const { supabase, user } = await requireOperator();
  const companyId = s(formData, "company_id");
  const meetingId = s(formData, "meeting_id");
  const admin = createAdminClient();
  const notRead = { ok: false, error: "いまの内容を読み込めなかったため、シートには何も入れていません。少し待って、もう一度「シートに入れる」を押してください。" };
  const { data: r, error: rErr } = await admin.from("meeting_records").select("pairs_text").eq("meeting_id", meetingId).eq("company_id", companyId).maybeSingle();
  // 読めなかっただけのときに「空です」と出さない
  if (rErr) { console.error("importPairs.record", rErr.code); return notRead; }
  const lines = String(r?.pairs_text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ok: false, error: "「その場で作った組」が空です。先に書いて保存してください。" };
  const { data: ex, error: exErr } = await admin.from("sheet_rows").select("value_raw, seq").eq("company_id", companyId);
  // いまの組を読めないまま進むと、番号が1から始まってぶつかり、登録済みの組かどうかも分からない
  if (exErr) { console.error("importPairs.rows", exErr.code); return notRead; }
  const have = new Set((ex ?? []).map((x) => String(x.value_raw ?? "").trim()));
  let seq = Math.max(0, ...(ex ?? []).map((x) => x.seq as number)) + 1;
  const rows: Record<string, unknown>[] = [];
  for (const l of lines) {
    const [v, e] = l.split(/[｜|]/).map((x) => x.trim());
    if (!v || have.has(v)) continue;
    have.add(v);
    rows.push({ company_id: companyId, seq: seq++, value_raw: v, experience_value_v1: e || null, facet: "functional", round: 1, created_by: "operator" });
  }
  if (!rows.length) return { ok: false, error: "入れる組がありません（すべて登録済みか、形が読めません）。" };
  const { error } = await admin.from("sheet_rows").insert(rows);
  if (error) return { ok: false, error: "シートに入れられませんでした：" + error.message };
  await admin.from("meeting_records").update({ pairs_imported_at: new Date().toISOString() }).eq("meeting_id", meetingId);
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.meeting.pairs_import", payload: { meeting_id: meetingId, count: rows.length } });
  revalidatePath(`/admin/${companyId}`);
  revalidatePath(`/admin/${companyId}/meetings/${meetingId}`);
  revalidatePath("/", "layout");
  return { ok: true, done: `${rows.length}組を提供価値シートに入れました。お客様の STEP 1 に、運営が入れた行として並びます。` };
}
