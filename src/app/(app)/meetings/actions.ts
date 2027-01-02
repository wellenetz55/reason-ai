"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireCustomer, isMember } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyOperators } from "@/server/notify";
import { MEETING_LABEL, fmtMeeting } from "@/lib/meetings";

type Result = { ok: boolean; error?: string };
/** 選べなかった・取り下げられなかったときの終わり方：画面を描き直し（送信中の表示を残さず、いまの候補を出す）、理由を返す */
const failed = (error: string): Result => { revalidatePath("/", "layout"); return { ok: false, error }; };
const NOT_SAVED = "保存できませんでした。少し待って、もう一度お試しください。";
const GONE = "選んだ候補日は、日時が過ぎたか、日程が先に決まった・変わったため、選べませんでした。いま出ている日程をご確認ください。";
const NOT_NOW = "いまは面談の日程を変えられません。ご希望は「ベレネッツに質問を残す」からお知らせください。";
const ADMIN_ONLY = "面談の日程は、御社の担当者（主担当）が選びます。";

const PICKABLE = ["session1", "midcheck", "session2", "session3"];

/** 書き込みできる会社か。編集終了・解約（再アクセス中も含む）は不可。契約前（diagnosed）はキックオフだけ可 */
function canTouch(status: string, kind: string) {
  if (["grace", "locked", "cancelled"].includes(status)) return false; // 猶予期間も面談日程は動かさない（閲覧のみ）
  if (status === "diagnosed" && kind !== "kickoff") return false;
  return true;
}

/**
 * ベレネッツが候補として複数入れた面談（確認セッションなど）から、お客様が1つ選ぶ。
 * 選んだ日時の面談を残し（会議URLは残る）、ほかの未実施の候補は外す。ベレネッツに通知。
 */
export async function chooseMeeting(formData: FormData): Promise<Result> {
  const { company, user, profile, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  if (isMember(profile)) return failed(ADMIN_ONLY); // 面談日程の選択・別日の希望は担当者だけ
  const kind = String(formData.get("kind") || "");
  const iso = String(formData.get("date") || "");
  if (!canTouch(company.status, kind)) return failed(NOT_NOW);
  if (!PICKABLE.includes(kind) || !iso || Number.isNaN(Date.parse(iso)) || new Date(iso) <= new Date()) return failed(GONE);
  const admin = createAdminClient();
  const { data: ms, error: readErr } = await admin.from("company_meetings").select("id, scheduled_at, meeting_url").eq("company_id", company.id).eq("kind", kind).is("held_at", null);
  if (readErr) return failed(NOT_SAVED);
  const t = new Date(iso).getTime();
  const same = (ms ?? []).find((m) => new Date(m.scheduled_at as string).getTime() === t);
  if (!same) return failed(GONE); // 候補に無い日時は選べない
  // 外すのは未来の候補だけ。過去の未実施の面談（実施済みの押し忘れ・記録あり）は残す
  const others = (ms ?? []).filter((m) => m.id !== same.id && new Date(m.scheduled_at as string).getTime() > Date.now());
  // 候補が1件しか無い（すでに確定）・二度押し → 何もしない（通知も重ねない）
  if (others.length === 0) { revalidatePath("/", "layout"); return { ok: true }; }
  // ほかの候補を外せなかったときは、決まったことにしない（候補が残ったまま、ベレネッツにだけ「決まった」と届くため）
  const { error: delErr } = await admin.from("company_meetings").delete().in("id", others.map((m) => m.id));
  if (delErr) return failed(NOT_SAVED);
  const label = MEETING_LABEL[kind] ?? kind;
  // 会議URLがまだ無いときだけ「URLを入れる」番としてベレネッツに残す（メールは常に送る）
  if (!same.meeting_url) await admin.from("alerts").insert({ company_id: company.id, kind: "escalation", payload: { type: "meeting_chosen", kind, date: iso, by: user.id } });
  await admin.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "meeting.choose", payload: { kind, date: iso } });
  await notifyOperators({ subject: `${company.name} が${label}の日程を選びました（${fmtMeeting(iso)}）`, lines: [`${company.name} の担当者が、${label}の日程を ${fmtMeeting(iso)} に決めました。`, "面談に会議URLを入れてください。ほかの候補日は自動で外しました。"], path: `/admin/${company.id}` });
  revalidatePath("/", "layout");
  // ホームで選んだときは候補の枠が消えるだけになるので、決まった印を付けてホームへ戻す（文は画面側が決まった記号から引く）
  if (formData.get("from") === "home") redirect(`/?meeting=chosen&kind=${kind}`);
  return { ok: true };
}

const NOT_OPEN = "候補日は、すでに取り下げ済みか、日時が過ぎたか、日程が決まった・変わったため、今回は何も変えていません。日程が出ていないときは、ベレネッツからのご連絡をお待ちください。変更のご希望は「ベレネッツに質問を残す」からお知らせください。";
const DECLINABLE = ["kickoff", ...PICKABLE];

/**
 * 「すべての日程が難しい（別日を希望）」。候補はすべて外し、ベレネッツに新しい候補を出してもらう。
 * お客様に希望日を入れさせない（候補の提示はベレネッツ側からのみ）。
 */
export async function requestOtherDates(formData: FormData): Promise<Result> {
  const { company, user, profile, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  if (isMember(profile)) return failed(ADMIN_ONLY); // 面談日程の選択・別日の希望は担当者だけ
  const kind = String(formData.get("kind") || "");
  if (!DECLINABLE.includes(kind) || !canTouch(company.status, kind)) return failed(NOT_NOW);
  // キックオフの日程は入金確認後に選ぶもの（chooseKickoff と同じ条件）。入金前は取り下げもできない
  if (kind === "kickoff" && !company.paid_at) return failed(NOT_NOW);
  const admin = createAdminClient();
  const { data: ms, error: readErr } = await admin.from("company_meetings").select("id, scheduled_at").eq("company_id", company.id).eq("kind", kind).is("held_at", null);
  if (readErr) return failed(NOT_SAVED);
  const future = (ms ?? []).filter((m) => new Date(m.scheduled_at as string).getTime() > Date.now());
  // 「候補」が並んでいるときだけ取り下げられる。確定済み（1件だけ／キックオフ日を選び済み）は消さない
  let candidateCount = future.length;
  let clearResults = false; // 結果ページの候補日も消すか
  if (kind === "kickoff") {
    const { data: dr, error: drErr } = await admin.from("diagnosis_results").select("chosen_date, candidate_dates").eq("company_id", company.id).maybeSingle();
    if (drErr) return failed(NOT_SAVED);
    if (dr?.chosen_date) return failed(NOT_OPEN);
    const fromResults = ((dr?.candidate_dates ?? []) as string[]).filter((d) => new Date(d).getTime() > Date.now());
    // loadKickoff と同じ判定：結果ページの候補が無く面談が1件だけ＝確定とみなす。それ以外の未選択は候補
    if (fromResults.length === 0 && future.length === 1) return failed(NOT_OPEN);
    candidateCount = fromResults.length + future.length;
    clearResults = fromResults.length > 0;
    if (candidateCount < 1) return failed(NOT_OPEN);
  } else if (candidateCount < 2) return failed(NOT_OPEN);
  // 候補を外せなかったときは、取り下げたことにしない（候補が残ったまま「承りました」と出さない）
  if (future.length) {
    const { error } = await admin.from("company_meetings").delete().in("id", future.map((m) => m.id));
    if (error) return failed(NOT_SAVED);
  }
  // 面談のあとに消す。候補が結果ページに無いときは触らない（ここで失敗しても、候補が残っているので押し直せる）
  if (clearResults) {
    const { error } = await admin.from("diagnosis_results").update({ candidate_dates: [], updated_at: new Date().toISOString() }).eq("company_id", company.id); // 時刻も変える（管理画面で「結果を書く」を開いたままのベレネッツが、断られた候補日を保存し直さないように。saveDiagnosis で比べる）
    if (error) return failed(NOT_SAVED);
  }
  const label = MEETING_LABEL[kind] ?? kind;
  // 同じ種類の「別日希望」が未対応で残っていれば重ねて出さない
  const { data: dup } = await admin.from("alerts").select("id").eq("company_id", company.id).is("resolved_at", null).contains("payload", { type: "dates_declined", kind }).limit(1).maybeSingle();
  if (!dup) await admin.from("alerts").insert({ company_id: company.id, kind: "escalation", payload: { type: "dates_declined", kind, by: user.id } });
  await admin.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "meeting.decline_dates", payload: { kind, n: future.length } });
  if (!dup) await notifyOperators({ subject: `${company.name}：${label}の候補日がすべて合いませんでした（別日を希望）`, lines: [`${company.name} の担当者が、${label}の候補日について「すべての日程が難しい」を選びました。`, "管理画面の面談に、新しい候補日を3つほど登録してください（登録するとお客様の画面に候補として出ます）。"], path: `/admin/${company.id}` });
  revalidatePath("/", "layout");
  if (formData.get("from") === "home") redirect(`/?meeting=declined&kind=${kind}`);
  return { ok: true };
}
