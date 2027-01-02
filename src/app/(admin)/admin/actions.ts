"use server";
import { stripHonorific } from "@/lib/personName";
import { listAllUsers } from "@/server/users";
import { MEETING_LABEL, fmtMeeting, safeMeetingUrl, toLocalInput } from "@/lib/meetings";
import { fateOf } from "@/lib/editBase";
import { STATUS_LABEL } from "@/lib/stages";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/session";
import type { KeepResult } from "@/components/KeepForm";
import { applyStatus, advanceAfterMeeting } from "@/server/statusAdvance";

export async function createCompany(formData: FormData): Promise<KeepResult> {
  const { supabase } = await requireOperator();
  const name = String(formData.get("name") || "").trim();
  revalidatePath("/admin");
  if (!name) return { ok: false, error: "会社名を入力してください（空白だけでは追加できません）。" };
  const { error } = await supabase.from("companies").insert({ name, status: "diagnosed" });
  if (error) { console.error("createCompany", error.message); return { ok: false, error: "会社を追加できませんでした。会社名は欄に残しています。少し待って、もう一度「追加」を押してください。" }; }
  return { ok: true, notice: `「${name}」を追加しました。上の一覧の「契約前（適合診断）」にあります。` };
}

export async function setStatus(formData: FormData): Promise<Result> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("company_id"));
  const status = String(formData.get("status"));
  const ok = await applyStatus(supabase, id, status);
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  if (ok) return { ok: true };
  // 変わらなかった理由を分けて伝える（すでにその状態だった／保存できなかった）
  const { data: cur } = await supabase.from("companies").select("status").eq("id", id).maybeSingle();
  if (cur?.status === status) return { ok: false, error: `会社の状態は、すでに「${STATUS_LABEL[status]}」です。` };
  return { ok: false, error: "会社の状態を変えられませんでした。お客様の画面も変わっていません。少し待って、もう一度お試しください。" };
}

const NOT_SAVED = "担当者として登録できませんでした。招待メールは送っていません。少し待って、もう一度メールアドレスを入れて「追加して招待する」を押してください";
const NOT_UNBANNED = "担当者として登録しましたが、サインインできる状態にできませんでした。招待メールは送っていません。少し待って、同じメールアドレスをもう一度入れて「追加して招待する」を押してください";

/** 会社の担当者を登録して招待メールを送る（既存アカウントならマジックリンク） */
export async function inviteCustomer(formData: FormData) {
  const { supabase } = await requireOperator();
  const companyId = String(formData.get("company_id"));
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const name = stripHonorific(String(formData.get("display_name") || "")); // 「様」はアプリが付ける
  const { redirect } = await import("next/navigation");
  if (!email) return;
  const { data: co } = await supabase.from("companies").select("status").eq("id", companyId).single();
  const gate = await (await import("@/server/intake")).inviteGate(companyId, co?.status ?? "diagnosed");
  if (!gate.ok) redirect(`/admin/${companyId}?member_error=${encodeURIComponent(gate.reason)}#members`);
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: list, failed } = await listAllUsers(admin);
  // 一覧を読み切れないまま進むと、登録済みの人（別の会社の人を含む）を「新しい人」として登録し直してしまう
  if (failed) redirect(`/admin/${companyId}?member_error=${encodeURIComponent(NOT_SAVED)}#members`);
  const existing = list?.users.find((u) => u.email?.toLowerCase() === email);
  // その会社の最初の1人は担当者（承認・決定ができる人）にする。既にいる人を数えるときは、本人は除く
  const { count: others, error: ce } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("company_id", companyId).neq("id", existing?.id ?? "00000000-0000-0000-0000-000000000000");
  // 人数を読めないまま進むと、2人目以降を主担当にしてしまう
  if (ce) redirect(`/admin/${companyId}?member_error=${encodeURIComponent("いまの担当者を読み込めませんでした。招待メールは送っていません。少し待って、もう一度「追加して招待する」を押してください")}#members`);
  const firstRole = (others ?? 0) === 0 ? "customer_admin" : "customer_member";
  if (existing) {
    const { data: prof, error: pe } = await admin.from("profiles").select("role, company_id, display_name").eq("id", existing.id).maybeSingle();
    // 読めないまま進むと、運営者・別の会社の人かどうかを確かめずに登録してしまう
    if (pe) redirect(`/admin/${companyId}?member_error=${encodeURIComponent(NOT_SAVED)}#members`);
    if (prof?.role === "operator") redirect(`/admin/${companyId}?member_error=${encodeURIComponent("そのメールアドレスは運営者です。顧客の担当者には登録できません")}#members`);
    if (prof?.company_id && prof.company_id !== companyId) redirect(`/admin/${companyId}?member_error=${encodeURIComponent("そのメールアドレスは別の会社の担当者として登録済みです")}#members`);
    const { error: ue } = await admin.from("profiles").upsert({ id: existing.id, company_id: companyId, role: prof?.role ?? firstRole, display_name: name || prof?.display_name || existing.email, disabled_at: null });
    if (ue) { console.error("inviteCustomer.profile", ue.code); redirect(`/admin/${companyId}?member_error=${encodeURIComponent(NOT_SAVED)}#members`); }
    // 外していた人を追加し直したときは、サインインの停止も解く
    const { error: be } = await admin.auth.admin.updateUserById(existing.id, { ban_duration: "none" });
    if (be) { console.error("inviteCustomer.unban", be.status); revalidatePath(`/admin/${companyId}`); redirect(`/admin/${companyId}?member_error=${encodeURIComponent(NOT_UNBANNED)}#members`); }
    const { error: oe } = await admin.auth.signInWithOtp({ email, options: { emailRedirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`, shouldCreateUser: false } });
    // 登録は済んでいるが、メールだけ送れなかったとき（続けて送ると、次に送れるまで待ち時間がある）。「送りました」と出さない
    if (oe) {
      console.error("inviteCustomer.signInWithOtp", oe.status, (oe as { code?: string }).code);
      revalidatePath(`/admin/${companyId}`);
      redirect(`/admin/${companyId}?member_error=${encodeURIComponent("担当者として登録しましたが、招待メールを送れませんでした。1〜2分おいて、同じメールアドレスでもう一度「追加して招待する」を押してください（続くときは1時間ほどおいてください）")}#members`);
    }
  } else {
    const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback` });
    if (error || !invited?.user) redirect(`/admin/${companyId}?member_error=${encodeURIComponent(error?.message ?? "招待できませんでした")}#members`);
    const { error: ue } = await admin.from("profiles").upsert({ id: invited!.user!.id, company_id: companyId, role: firstRole, display_name: name || email });
    // 招待メールは出たが登録が無いと、本人はリンクを押してもサインインできない。「送りました」とだけ出さない
    if (ue) {
      console.error("inviteCustomer.profile", ue.code);
      redirect(`/admin/${companyId}?member_error=${encodeURIComponent("招待メールは送りましたが、担当者として登録できませんでした（このままでは、本人がリンクを押しても入れません）。1〜2分おいて、同じメールアドレスでもう一度「追加して招待する」を押してください")}#members`);
    }
  }
  revalidatePath(`/admin/${companyId}`);
  redirect(`/admin/${companyId}?member_ok=1#members`);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** お客様の担当者を外す（退職など）。サインインを止める。追加し直せば戻せる。主担当は外せない（先に別の人を主担当にする） */
export async function disableCustomer(formData: FormData) {
  await requireOperator();
  const id = String(formData.get("id") || "");
  const companyId = String(formData.get("company_id") || "");
  if (!UUID_RE.test(id) || !UUID_RE.test(companyId)) return;
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: p } = await admin.from("profiles").select("role, company_id").eq("id", id).maybeSingle();
  if (!p || p.company_id !== companyId || p.role === "operator") return;
  if (p.role === "customer_admin") redirect(`/admin/${companyId}?member_error=${encodeURIComponent("主担当は外せません。先に別の人を主担当にしてください")}#members`);
  const { error } = await admin.from("profiles").update({ disabled_at: new Date().toISOString() }).eq("id", id);
  // 外せていないのに先へ進むと、「外した」つもりの人がそのまま入れる。サインインの停止も、記録できたときだけ行う
  if (error) { console.error("disableCustomer", error.message); revalidatePath(`/admin/${companyId}`); redirect(`/admin/${companyId}?member_error=${encodeURIComponent("外せませんでした。この人はまだサインインできます。少し待って、もう一度「外す」を押してください")}#members`); }
  // 停止に失敗しても、外した記録（disabled_at）があるので、アプリには入れない（requireUser が止める）
  const { error: be } = await admin.auth.admin.updateUserById(id, { ban_duration: "876000h" }); // 約100年サインインを止める
  if (be) console.error("disableCustomer.ban", be.status);
  revalidatePath(`/admin/${companyId}`);
}

/** 主担当を替える。選んだ人を主担当に、それまでの主担当はメンバーにする（主担当は1人） */
export async function setMainContact(formData: FormData) {
  await requireOperator();
  const id = String(formData.get("id") || "");
  const companyId = String(formData.get("company_id") || "");
  if (!UUID_RE.test(id) || !UUID_RE.test(companyId)) return;
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: p } = await admin.from("profiles").select("role, company_id, disabled_at").eq("id", id).maybeSingle();
  if (!p || p.company_id !== companyId || p.role === "operator" || p.disabled_at) return;
  // 先に新しい主担当を立ててから、ほかの主担当を外す（途中で失敗しても主担当がいなくならないように）
  const { error } = await admin.from("profiles").update({ role: "customer_admin" }).eq("id", id);
  if (error) redirect(`/admin/${companyId}?member_error=${encodeURIComponent("主担当を替えられませんでした")}#members`);
  const { error: oldErr } = await admin.from("profiles").update({ role: "customer_member" }).eq("company_id", companyId).eq("role", "customer_admin").neq("id", id);
  revalidatePath(`/admin/${companyId}`);
  // 前の主担当をメンバーに替えられないと主担当が2人になり、どちらの行にもボタンが出ず直せない。新しい人を元に戻して、替えなかったことにする
  if (oldErr) {
    console.error("setMainContact.old", oldErr.message);
    // 返事が届かなかっただけで、入れ替えは済んでいることがある。そのまま戻すと主担当がいなくなるので、先に確かめる
    const { data: still, error: stillErr } = await admin.from("profiles").select("id").eq("company_id", companyId).eq("role", "customer_admin").neq("id", id);
    if (!stillErr && !still?.length) return;
    const { error: undoErr } = stillErr ? { error: stillErr } : await admin.from("profiles").update({ role: p.role }).eq("id", id);
    if (undoErr) console.error("setMainContact.undo", undoErr.message);
    redirect(`/admin/${companyId}?member_error=${encodeURIComponent(undoErr ? "主担当の入れ替えが途中で止まり、主担当が2人になっている可能性があります。画面を読み込み直して2人のままなら、ほかの担当者（いなければ一時的に追加）を一度主担当にしてから、選び直してください" : "主担当を替えられませんでした。主担当は前のままです。少し待って、もう一度お試しください")}#members`);
  }
}

const CONTRACT_COLS = { applied: "applied_at", contracted: "contracted_at", paid: "paid_at" } as const;

/** 申込・契約・入金の日時を記録する／取り消す（契約と請求そのものはアプリ外） */
export async function setContractStep(formData: FormData) {
  const { supabase } = await requireOperator();
  const id = String(formData.get("company_id"));
  const step = String(formData.get("step")) as keyof typeof CONTRACT_COLS;
  const col = CONTRACT_COLS[step];
  if (!col) return;
  const clear = formData.get("clear") === "1";
  const failed = () => redirect(`/admin/${id}?status_error=${encodeURIComponent("申込・契約・入金の記録を保存できませんでした。何も変わっていません（お客様へのメールも送っていません）。少し待って、もう一度お試しください")}`);
  const now = new Date().toISOString();
  const patch: Record<string, string | null> = { [col]: clear ? null : now };
  if (!clear) {
    // 後の段階を記録したら、空いている前の段階も同時に埋める（顧客画面の進み具合が矛盾しないように）
    const { data: cur, error: curErr } = await supabase.from("companies").select("applied_at, contracted_at").eq("id", id).single();
    if (curErr) { console.error("setContractStep.read", curErr.message); failed(); } // 読めないまま進むと、前の段階の日時をいまの時刻で上書きしてしまう
    if ((step === "contracted" || step === "paid") && !cur?.applied_at) patch.applied_at = now;
    if (step === "paid" && !cur?.contracted_at) patch.contracted_at = now;
  }
  if (clear) {
    // 前の段階を取り消したら、後の段階もまとめて取り消す（顧客画面と食い違わないように）
    if (step === "applied") { patch.contracted_at = null; patch.paid_at = null; }
    if (step === "contracted") patch.paid_at = null;
  }
  const { error } = await supabase.from("companies").update(patch).eq("id", id);
  // 記録できていないのに「ご入金を確認しました」のメールを送らない
  if (error) { console.error("setContractStep", error.message); failed(); }
  let unsent = false; // お客様への案内メールを、1通でも送れなかった
  // 申込以降のどの段階を記録しても、「申込がありました」は対応済み。契約以降なら「診断結果を開きました」も済み
  // 入金を確認したら、お客様にキックオフ日を選んでもらう案内を送る
  if (!clear && step === "paid") {
    const { customerEmails, notifyCustomer } = await import("@/server/notify");
    const { data: co } = await supabase.from("companies").select("name").eq("id", id).single();
    // 候補日は「適合診断の結果」の候補と、面談に入れたキックオフの候補の両方を見る（お客様のホーム画面と同じ数え方）
    const { loadKickoff } = await import("@/server/kickoff");
    const k = await loadKickoff(id);
    // 候補日があるかを確かめられないときは、どちらの文も送らず、送れなかったことを下で知らせる（候補があるのに「あらためてご連絡します」と届くのを防ぐ）
    if (k.failed) unsent = true;
    else if (!k.chosen) {
      const lines = k.candidates.length
        ? ["ご入金を確認しました。ありがとうございます。", `選ばれる理由AIにサインインし、ホーム画面で、キックオフ（3時間・オンライン）の日を候補の${k.candidates.length}つからお選びください。`]
        : ["ご入金を確認しました。ありがとうございます。", "キックオフ（3時間・オンライン）の候補日は、あらためてベレネッツからご連絡します。"];
      // 日程を選べるのは担当者だけなので、キックオフ日を選んでもらうメールは担当者にだけ送る
      const { to: emails, failed: readFailed } = await customerEmails(id, { onlyAdmin: k.candidates.length > 0 });
      unsent = readFailed || emails.length === 0;
      for (const to of emails) {
        const sent = await notifyCustomer({ to, subject: k.candidates.length ? "ご入金を確認しました。キックオフ日をお選びください" : "ご入金を確認しました", lines: [co?.name ?? "", "ご担当者様", "", ...lines, "", "株式会社ベレネッツ"], path: "/" });
        if (!sent) unsent = true;
      }
    }
  }
  if (!clear) {
    await supabase.from("alerts").update({ resolved_at: now }).eq("company_id", id).is("resolved_at", null).contains("payload", { type: "program_applied" });
    if (step !== "applied") await supabase.from("alerts").update({ resolved_at: now }).eq("company_id", id).is("resolved_at", null).contains("payload", { type: "diagnosis_viewed" });
  }
  revalidatePath(`/admin/${id}`);
  revalidatePath("/admin");
  // 記録はできたが案内が届いていないと、お客様はキックオフ日を選ぶ番だと気づけない。黙って終わらせない
  if (unsent) redirect(`/admin/${id}?status_error=${encodeURIComponent("入金を記録しました。ただし、お客様への「ご入金を確認しました」のメールを、一部またはすべての担当者に送れませんでした（担当者が登録されていない場合、キックオフの候補日を読み込めなかった場合も含みます）。お客様に直接ご連絡ください")}`);
}

const MEETING_KINDS = ["kickoff", "session1", "midcheck", "session2", "session3", "advisor_monthly", "internal"] as const;

/** 面談を登録。日時はJSTで入力されたものをUTCに変換して保存 */
export async function createMeeting(formData: FormData) {
  const { supabase, user } = await requireOperator();
  const companyId = String(formData.get("company_id"));
  const kind = String(formData.get("kind"));
  const local = String(formData.get("scheduled_at") || ""); // "2026-10-13T14:00"（JST）
  const url = safeMeetingUrl(String(formData.get("meeting_url") || "")) ?? "";
  if (!companyId || !local || !(MEETING_KINDS as readonly string[]).includes(kind)) return;
  const scheduledAt = new Date(`${local}:00+09:00`).toISOString();
  const { error } = await supabase.from("company_meetings").insert({
    company_id: companyId,
    kind,
    scheduled_at: scheduledAt,
    meeting_url: url || null,
    created_by: user.id,
  });
  // 登録できていないのに要対応を済みにすると、日程を決める番だと気づけなくなる
  if (error) { console.error("createMeeting", error.message); redirect(`/admin/${companyId}?status_error=${encodeURIComponent("面談を登録できませんでした。少し待って、もう一度「面談を追加」を押してください")}`); }
  // 確認セッション①を登録したら「日程を決める番」のアラートは済み
  if (kind === "session1") await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "step2_done" });
  // 同じ種類の「別日を希望」は、新しい候補を登録した時点で済み
  await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "dates_declined", kind });
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/");
}

/** 面談の日時・会議URL・実施済を保存する。できなかったときは理由を返し、書いた内容は欄に残す（MeetingForm）。now：別の画面で変わっていて保存しなかったとき、いまの内容 */
export async function updateMeeting(formData: FormData): Promise<Result & { now?: { at: string; url: string }; done?: string }> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  // 会社はフォームの値ではなく、面談そのものの会社を使う（食い違ったフォームで別の会社の状態を進めない）
  const { data: own, error: ownErr } = await supabase.from("company_meetings").select("company_id, kind, scheduled_at, meeting_url").eq("id", id).maybeSingle();
  const NOT_SAVED = "面談を保存できませんでした。何も変わっていません。少し待って、もう一度お試しください。";
  if (ownErr) { console.error("updateMeeting.read", ownErr.code); return { ok: false, error: NOT_SAVED }; }
  if (!own) return { ok: false, error: "この面談は、もう登録されていません（お客様がほかの候補日を選んだ・別日を希望したときは、選ばれなかった候補が外れます）。保存していません。画面を読み込み直して、いまの面談を確かめてください。" };
  const companyId = own.company_id as string;
  const held = formData.get("held") === "1";
  const local = String(formData.get("scheduled_at") || "");
  const rawUrl = String(formData.get("meeting_url") || "").trim();
  const url = safeMeetingUrl(rawUrl) ?? "";
  if (rawUrl && !url) return { ok: false, error: "会議URLは「https://」から始まるものを入れてください。まだ保存していません。" };
  // 手を付けていない欄は書かない（開いたままの画面の古い日時・空のURLで、別の画面やお客様の操作のあとの内容を上書きしないため）
  const now = { at: toLocalInput(own.scheduled_at as string), url: (own.meeting_url as string | null) ?? "" };
  const atFate = local ? fateOf(formData.get("seen_at"), now.at, local) : "keep";
  const urlFate = fateOf(formData.get("seen_url"), now.url, url);
  if (atFate === "moved" || urlFate === "moved") return { ok: false, now, error: `この画面を開いたあとに、この面談が別の画面で変わっていたため、まだ保存していません。\nいまの日時：${fmtMeeting(own.scheduled_at as string)}　いまの会議URL：${now.url || "（なし）"}\n書いた内容は欄に残しています（手を付けていない欄は、いまの内容に入れ替えました）。欄の内容でよければ、もう一度押してください。` };
  const patch: Record<string, unknown> = {};
  if (urlFate === "write") patch.meeting_url = url || null;
  if (atFate === "write") patch.scheduled_at = new Date(`${local}:00+09:00`).toISOString();
  if (held) patch.held_at = new Date().toISOString();
  if (formData.get("unheld") === "1") patch.held_at = null; // 押し間違いを戻す（記録はそのまま残る）
  if (Object.keys(patch).length) {
    const { data: saved, error } = await supabase.from("company_meetings").update(patch).eq("id", id).select("id");
    // 保存できていないのに、要対応を済みにしたり会社の状態を進めたりしない
    if (error || !saved?.length) { console.error("updateMeeting", error?.message ?? "no row"); return { ok: false, error: NOT_SAVED }; }
  }
  // キックオフの日時を動かしたら、お客様が選んだ日（診断結果の chosen_date）も新しい日時にそろえる（ホームと次の面談の表示が食い違わないように）
  if (own.kind === "kickoff" && patch.scheduled_at && new Date(patch.scheduled_at as string).getTime() !== new Date(own.scheduled_at as string).getTime()) {
    await supabase.from("diagnosis_results").update({ chosen_date: patch.scheduled_at }).eq("company_id", companyId).eq("chosen_date", own.scheduled_at as string); // 選んだ日がこの面談の日だったときだけ
  }
  // URLが入っている／実施済みにしたら「日程が選ばれました」のアラートは済み
  if ((urlFate === "write" ? url : now.url) || held) await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "meeting_chosen", kind: own.kind });
  if (held) {
    const to = await advanceAfterMeeting(supabase, companyId, own.kind);
    if (to) {
      revalidatePath(`/admin/${companyId}`);
      revalidatePath("/", "layout");
      redirect(`/admin/${companyId}?status_ok=${encodeURIComponent(`${MEETING_LABEL[own.kind] ?? "面談"}を実施済にしたので、状態を「${STATUS_LABEL[to]}」に進めました。お客様側に次のステップが開きます`)}`);
    }
  }
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/");
  return { ok: true, done: Object.keys(patch).length ? "面談を保存しました。" : "書き換えた所が無いため、面談は変えていません。いまの内容を出しています。" };
}

/** ボタン1つの操作の結果。できなかったときは画面の下に理由を出し、書いた文は欄に残す（ResultForm） */
type Result = { ok: boolean; error?: string };

/** 顧客の質問に返事する。顧客側では質問の直下に表示される */
export async function answerQuestion(formData: FormData): Promise<Result> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id"));
  const body = String(formData.get("answered_body") || "").trim();
  revalidatePath(`/admin/${companyId}`);
  if (!id || !body) return { ok: false, error: "返事の文が空のため、保存していません。" };
  // 画面を開いたあとに、ほかのメンバーが返事をしていたら上書きしない（前の返事はどこにも残らないため）
  const upd = supabase.from("questions_to_operator").update({ answered_body: body, answered_at: new Date().toISOString() }).eq("id", id);
  const seen = formData.get("seen_at");
  const { data: saved, error } = await (seen === null ? upd : seen === "" ? upd.is("answered_at", null) : upd.eq("answered_at", String(seen))).select("id");
  if (!error && !saved?.length) {
    const { data: now, error: nowErr } = await supabase.from("questions_to_operator").select("answered_body, answered_at").eq("id", id).maybeSingle();
    if (nowErr) return { ok: false, error: "この画面を開いたあとに、別の画面で返事が保存されたようです。まだ保存していません。画面を読み込み直して、いまの返事を確かめてください（書いた文は、先に写しておいてください）。" };
    if (now?.answered_at) return { ok: false, error: `この画面を開いたあとに、別の画面で返事が保存されていたため、まだ保存していません。\nいまお客様に出ている返事：「${now.answered_body ?? ""}」\n書いた文は欄に残しています。この返事に替えるときは、もう一度押してください。` };
  }
  if (error || !saved?.length) {
    console.error("answerQuestion", error?.message ?? "no row");
    return { ok: false, error: "返事を保存できませんでした。お客様の画面には出ていません。書いた文は欄に残しています。少し待って、もう一度押してください。" };
  }
  revalidatePath("/ask");
  return { ok: true };
}

export async function resolveErrorReport(formData: FormData): Promise<Result> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id"));
  const note = String(formData.get("note") || "").trim();
  // まだ「対応済み」になっていないときだけ書く（開いたままの画面から押すと、別の画面で書いた、お客様に出ている対応内容が消えるため）
  const { data: saved, error } = await supabase.from("error_reports").update({ resolved_at: new Date().toISOString(), resolved_note: note || null }).eq("id", id).is("resolved_at", null).select("id");
  revalidatePath(`/admin/${companyId}`);
  if (!error && !saved?.length) {
    const { data: now } = await supabase.from("error_reports").select("resolved_at, resolved_note").eq("id", id).maybeSingle();
    if (now?.resolved_at) return { ok: false, error: `このエラーレポートは、別の画面で先に「対応済み」になっていたため、変えていません。\nいまお客様に出ている対応内容：${now.resolved_note ? `「${now.resolved_note}」` : "（なし）"}${note ? `\n保存していない対応内容：「${note}」` : ""}` };
  }
  if (error || !saved?.length) {
    console.error("resolveErrorReport", error?.message ?? "no row");
    return { ok: false, error: "「対応済み」を保存できませんでした。書いた対応内容は欄に残しています。少し待って、もう一度押してください。" };
  }
  revalidatePath("/admin");
  revalidatePath("/report");
  return { ok: true };
}

/** 顧客のサインインリンクを発行（メールが届かないときにベレネッツが直接渡す）。URLはクエリで会社ページに返す */
export async function issueSignInLink(formData: FormData) {
  const { supabase, user: op } = await requireOperator();
  const companyId = String(formData.get("company_id"));
  const email = String(formData.get("email") || "").trim().toLowerCase();
  if (!email) return;
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: prof, error: pe } = await admin.from("profiles").select("id").eq("company_id", companyId);
  const { data: list, failed } = await listAllUsers(admin);
  const u = list?.users.find((x) => x.email?.toLowerCase() === email);
  if (!u || !(prof ?? []).some((p) => p.id === u.id)) {
    const { redirect } = await import("next/navigation");
    // 読み込めなかっただけのときに「登録されていない」と出すと、登録済みの人をもう一度招待することになる
    if (pe || (!u && failed)) redirect(`/admin/${companyId}?link_error=${encodeURIComponent("担当者の一覧を読み込めず、登録されているかを確かめられませんでした。リンクは発行していません。少し待って、もう一度「発行」を押してください")}#signin-link`);
    redirect(`/admin/${companyId}?link_error=${encodeURIComponent("その会社の担当者として登録されていないメールアドレスです")}#signin-link`);
  }
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback` } });
  const { redirect } = await import("next/navigation");
  const hashed = data?.properties?.hashed_token;
  if (error || !hashed) redirect(`/admin/${companyId}?link_error=${encodeURIComponent(error?.message ?? "発行できませんでした")}#signin-link`);
  const url = `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?token_hash=${encodeURIComponent(hashed!)}&type=magiclink`;
  // トークンをURLに載せない（履歴・ログに残るため）。1回だけ読める短命クッキーで渡す
  const { cookies } = await import("next/headers");
  (await cookies()).set("issued_link", url, { httpOnly: true, secure: true, sameSite: "lax", path: `/admin/${companyId}`, maxAge: 120 });
  // 誰が・誰宛てに発行したかを残す（リンクそのものは残さない）
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: op.id, event: "admin.signin_link", payload: { to: email } });
  redirect(`/admin/${companyId}?link=1#signin-link`);
}

/** 解約した会社に、期限付きでダウンロードを戻す（days=0 で取り消し）。状態（cancelled）は変えない */
export async function setReaccess(formData: FormData) {
  const { supabase } = await requireOperator();
  const id = String(formData.get("company_id"));
  const days = Number(formData.get("days") || 0);
  const until = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const { error } = await supabase.from("companies").update({ reaccess_until: until }).eq("id", id).eq("status", "cancelled");
  const { redirect } = await import("next/navigation");
  if (error) redirect(`/admin/${id}?status_error=${encodeURIComponent("保存できませんでした（migration 0016 が未適用の可能性があります）：" + error.message)}`);
  // 閲覧を再開したら「閲覧の再開を依頼されました」は済み
  if (until) await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", id).is("resolved_at", null).contains("payload", { type: "reaccess_requested" });
  revalidatePath(`/admin/${id}`);
  revalidatePath("/", "layout");
}

/** 猶予・延長の終わりの日を変える（日本時間の日付。その日の終わりまで） */
export async function setPhaseEnd(formData: FormData): Promise<Result & { done?: string }> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("company_id"));
  const col = String(formData.get("col"));
  const day = String(formData.get("until") || "").trim();
  revalidatePath(`/admin/${id}`);
  if (!["grace_until", "extension_until"].includes(col) || !day) return { ok: false, error: "終わりの日が空のため、保存していません。" };
  const NOT_SAVED = "終わりの日を保存できませんでした。会社の記録は変わっていません。少し待って、もう一度「保存」を押してください。";
  const { data: cur, error: curErr } = await supabase.from("companies").select("status, grace_until, extension_until").eq("id", id).maybeSingle();
  if (curErr || !cur) { console.error("setPhaseEnd.read", curErr?.code ?? "no row"); return { ok: false, error: NOT_SAVED }; }
  // 開いたままの画面で、状態が先に変わっていた（毎朝の自動処理で「編集終了」になったなど）。日付だけ直しても、お客様の画面は戻らない
  if (cur.status !== (col === "grace_until" ? "grace" : "extended")) return { ok: false, error: `この画面を開いたあとに、会社の状態が「${STATUS_LABEL[cur.status] ?? cur.status}」に変わっていたため、終わりの日は保存していません。期間を延ばすときは、先に「状態を変える」で状態を戻してから、日付を入れてください。` };
  // 手を付けていない日付は書かない（別の画面で延ばした日を、開いたままの画面の古い日付に戻さないため）。いまと同じ日付なら書く（状態を変えた時刻のまま入っている終わりを、その日の23:59にそろえる）
  const now = col === "grace_until" ? cur.grace_until : cur.extension_until;
  const nowDay = now ? toLocalInput(now as string).slice(0, 10) : "";
  const fate = fateOf(formData.get("seen_until"), nowDay, day);
  if (fate === "keep" && day !== nowDay) return { ok: true, done: `日付を書き換えていないため、変えていません。いまの終わりの日は ${nowDay} です。` };
  if (fate === "moved") return { ok: false, error: `この画面を開いたあとに、終わりの日が別の画面で ${nowDay || "空"} に変わっていたため、まだ保存していません（入れた日付：${day}）。欄には、いまの日付を出しています。変えるときは、もう一度日付を入れて「保存」を押してください。` };
  const { data: saved, error } = await supabase.from("companies").update({ [col]: new Date(`${day}T23:59:00+09:00`).toISOString() }).eq("id", id).select("id");
  // 延ばしたつもりで保存できていないと、毎朝の自動処理が前の日付のまま次の状態へ移してしまう
  if (error || !saved?.length) {
    console.error("setPhaseEnd", error?.message ?? "no row");
    return { ok: false, error: NOT_SAVED };
  }
  return { ok: true, done: `終わりの日を ${day} にしました。` };
}

/** アラートを手で「済み」にする */
export async function resolveAlert(formData: FormData): Promise<Result> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id") || "");
  const { error } = await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("id", id).is("resolved_at", null);
  revalidatePath("/admin");
  if (companyId) revalidatePath(`/admin/${companyId}`);
  if (error) { console.error("resolveAlert", error.message); return { ok: false, error: "「済みにする」を保存できませんでした。少し待って、もう一度押してください。" }; }
  return { ok: true };
}

/** 発行したサインインリンクを表示し終えたら、クッキーを消す（再読み込み・戻るで再表示させない） */
export async function clearIssuedLink(companyId: string) {
  await requireOperator();
  const { cookies } = await import("next/headers");
  (await cookies()).set("issued_link", "", { httpOnly: true, secure: true, sameSite: "lax", path: `/admin/${companyId}`, maxAge: 0 });
}
