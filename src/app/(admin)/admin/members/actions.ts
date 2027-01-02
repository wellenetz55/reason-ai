"use server";
import { listAllUsers } from "@/server/users";
import { revalidatePath } from "next/cache";
import { requireOperator, requireSuperAdmin } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import type { KeepResult } from "@/components/KeepForm";

const APP = () => process.env.NEXT_PUBLIC_APP_URL;
/** 画面を移らずに結果を返す（同じ画面へ送り直すと、「メンバーを追加」に入れたお名前・メールアドレス・権限が消えるため） */
type Result = { ok: boolean; error?: string; done?: string };
const stop = (error: string): Result => ({ ok: false, error });
/** 一覧の内容が変わっているかもしれないとき：一覧を読み直してから理由を返す */
const stopFresh = (error: string): Result => { revalidatePath("/admin/members"); return stop(error); };

/** ベレネッツのメンバーを追加（スーパー管理者のみ）。招待メール（マジックリンク）が届く */
export async function inviteOperator(formData: FormData): Promise<KeepResult> {
  await requireSuperAdmin();
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const name = String(formData.get("display_name") || "").trim();
  const isSuper = formData.get("role") === "super";
  if (!email || !name) return stop("お名前とメールアドレスを入れてください");
  const admin = createAdminClient();
  const { data: list0, failed } = await listAllUsers(admin);
  // 読み切れないまま進むと、お客様の担当者かどうかを確かめずに運営者にしてしまう
  const notChecked = "登録済みの方かどうかを確かめられませんでした。追加も招待もしていません。少し待って、もう一度押してください";
  if (failed) return stop(notChecked);
  const ex = list0?.users.find((u) => u.email?.toLowerCase() === email);
  if (ex) {
    const { data: p, error: re } = await admin.from("profiles").select("*").eq("id", ex.id).maybeSingle();
    if (re) return stop(notChecked);
    // 既に顧客の担当者として登録されている人は、運営者にしない
    if (p && p.role !== "operator") return stop("そのメールアドレスは顧客の担当者として登録済みです。ベレネッツのメンバーには追加できません");
    // 有効なメンバーをもう一度「追加」しても権限は変えない（スーパー管理者が0人になるのを防ぐ）。権限は一覧の「〜にする」で変える
    if (p && p.role === "operator" && !p.disabled_at) return stop("そのメールアドレスはすでにメンバーです。権限は一覧から変えてください");
  }
  let uid = ex?.id;
  let mailFailed = false;
  if (!ex) {
    const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${APP()}/auth/callback` });
    if (error || !invited?.user) return stop("招待できませんでした：" + (error?.message ?? ""));
    uid = invited!.user!.id;
  } else {
    // 以前に削除したメンバーを戻す場合は、サインインの停止を解く
    await admin.auth.admin.updateUserById(ex.id, { ban_duration: "none" });
    const { error: oe } = await admin.auth.signInWithOtp({ email, options: { emailRedirectTo: `${APP()}/auth/callback`, shouldCreateUser: false } });
    if (oe) { console.error("inviteOperator.signInWithOtp", oe.status, (oe as { code?: string }).code); mailFailed = true; }
  }
  const { error: pe } = await admin.from("profiles").upsert({ id: uid!, company_id: null, role: "operator", display_name: name, is_super_admin: isSuper, disabled_at: null });
  if (pe) return stop("保存できませんでした（SQL 0017 が未実行の可能性があります）：" + pe.message);
  revalidatePath("/admin/members");
  // メールの送信だけが失敗したとき（続けて送ると、次に送れるまで待ち時間がある）。登録は済んでいるので、送れたとは言わない
  if (mailFailed) return { ok: true, warn: true, notice: "メンバーに追加しましたが、メールを送れませんでした。1〜2分おいて、ご本人にサインイン画面でメールアドレスを入れてもらってください（まだ一度もサインインしていない方には、一覧の「招待を再送」でも送れます。続くときは1時間ほどおいてください）" };
  return { ok: true, notice: "追加して、招待メールを送りました。" };
}

/** 招待メールを再送（管理者なら誰でも） */
export async function resendInvite(formData: FormData): Promise<Result> {
  await requireOperator();
  const email = String(formData.get("email") || "").trim().toLowerCase();
  if (!email) return stop("メールアドレスを読み込めませんでした。画面を読み込み直してください");
  const { error } = await createAdminClient().auth.signInWithOtp({ email, options: { emailRedirectTo: `${APP()}/auth/callback`, shouldCreateUser: false } });
  if (error) {
    console.error("resendInvite.signInWithOtp", error.status, (error as { code?: string }).code);
    return stop("招待メールを送れませんでした。続けて送ると、次に送れるまで待ち時間があります。1〜2分おいて、もう一度「招待を再送」を押してください（続くときは1時間ほどおいてください）");
  }
  revalidatePath("/admin/members"); // 画面を描き直す（送信中の表示が残らないように）
  return { ok: true, done: "招待メールを再送しました。" };
}

/** 有効なスーパー管理者の人数 */
async function superCount() {
  const { data, error } = await createAdminClient().from("profiles").select("id, is_super_admin, disabled_at").eq("role", "operator");
  if (error) { console.error("superCount", error.code); return null; } // 読めなかった（0人とは分ける）
  return (data ?? []).filter((p) => p.is_super_admin && !p.disabled_at).length;
}

/** メンバーを削除（スーパー管理者のみ）。履歴（回答・面談の記録）を残すため行は消さず、サインインを止める */
export async function removeOperator(formData: FormData): Promise<Result> {
  const { user } = await requireSuperAdmin();
  const id = String(formData.get("id") || "");
  if (!id) return stop("画面を読み込み直して、もう一度お試しください");
  if (id === user.id) return stop("自分自身は削除できません");
  const admin = createAdminClient();
  const { data: p, error: pe } = await admin.from("profiles").select("role, is_super_admin").eq("id", id).maybeSingle();
  if (pe) { console.error("removeOperator.read", pe.code); return stop("メンバーの情報を読み込めなかったため、削除していません。この人は、まだ管理画面を使えます。少し待って、もう一度「削除する」を押してください"); }
  if (p?.role !== "operator") return stopFresh("この人は、いまはメンバーではありません。一覧を確かめてください");
  const { data: saved, error } = await admin.from("profiles").update({ disabled_at: new Date().toISOString(), is_super_admin: false }).eq("id", id).select("id");
  // 削除できていないのに「削除しました」と出すと、外したつもりの人が、全社の管理画面をそのまま使える
  if (error || !saved?.length) { console.error("removeOperator", error?.code ?? "no row"); return stopFresh("削除できたことを確かめられませんでした。この人は、まだ管理画面を使えるかもしれません。一覧に残っているときは、少し待って、もう一度「削除する」を押してください"); }
  // 約100年サインインを止める（あとで「追加」し直せば戻せる）。停止に失敗しても、削除の記録（disabled_at）があるので、アプリには入れない（requireUser が止める）
  const { error: be } = await admin.auth.admin.updateUserById(id, { ban_duration: "876000h" });
  if (be) console.error("removeOperator.ban", be.status);
  revalidatePath("/admin/members");
  return { ok: true, done: "メンバーを削除しました（サインインできなくなりました）。" };
}

/** 権限を変える（スーパー管理者のみ）。スーパー管理者が0人にはならないようにする */
export async function setOperatorRole(formData: FormData): Promise<Result> {
  await requireSuperAdmin();
  const id = String(formData.get("id") || "");
  const toSuper = formData.get("role") === "super";
  if (!id) return stop("画面を読み込み直して、もう一度お試しください");
  const admin = createAdminClient();
  const roleFailed = "権限を変えられたことを確かめられませんでした。一覧で、いまの権限を確かめてください。変わっていないときは、少し待って、もう一度お試しください";
  const notChanged = "メンバーの情報を読み込めなかったため、権限は変えていません。少し待って、もう一度お試しください";
  const { data: p, error: pe } = await admin.from("profiles").select("role, is_super_admin, disabled_at").eq("id", id).maybeSingle();
  if (pe) { console.error("setOperatorRole.read", pe.code); return stop(notChanged); }
  if (p?.role !== "operator" || p.disabled_at) return stopFresh("この人は、別の画面で先に削除されていたため、権限は変えていません");
  const supers = !toSuper && p.is_super_admin ? await superCount() : undefined;
  if (supers === null) return stop(notChanged);
  if (typeof supers === "number" && supers <= 1) return stop("スーパー管理者が1人もいなくなるため、変更できません");
  const { data: saved, error } = await admin.from("profiles").update({ is_super_admin: toSuper }).eq("id", id).select("id");
  revalidatePath("/admin/members");
  // 変えられていないのに「権限を変えました」と出さない（スーパー管理者から外したつもりの人が、そのまま権限を持ち続けるため）
  if (error || !saved?.length) { console.error("setOperatorRole", error?.code ?? "no row"); return stop(roleFailed); }
  return { ok: true, done: "権限を変えました。" };
}

/** 今すぐ Dropbox に保存（スーパー管理者のみ） */
export async function backupNow(): Promise<Result> {
  await requireSuperAdmin();
  const { backupToDropbox } = await import("@/server/dropbox");
  const r = await backupToDropbox("manual");
  revalidatePath("/admin/members"); // 「前回」の欄も新しくする
  if (!r.ok) return stop("Dropbox に保存できませんでした：" + (r.error ?? ""));
  return { ok: true, done: r.error ? "Dropbox に保存しましたが、一部のデータが欠けています。「前回」の欄を確かめてください。" : "Dropbox に保存しました。" };
}

/** Dropbox との接続を切る（スーパー管理者のみ）。Dropbox 側のファイルは消さない */
export async function disconnectDropbox(): Promise<Result> {
  await requireSuperAdmin();
  const { deleteSetting } = await import("@/server/dropbox");
  try {
    await deleteSetting("dropbox");
  } catch (e) {
    console.error("disconnectDropbox", (e as Error).message);
    return stopFresh("接続を切れたことを確かめられませんでした。接続先が残っているときは、少し待って、もう一度お試しください");
  }
  revalidatePath("/admin/members");
  return { ok: true, done: "Dropbox との接続を切りました（Dropbox 内のファイルは残っています）。" };
}
