import "server-only";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { loginErrorUrl } from "@/lib/loginErrors";

export type Profile = {
  id: string;
  company_id: string | null;
  role: "customer_admin" | "customer_member" | "operator";
  display_name: string | null;
  title: string | null;
  /** ベレネッツ側のスーパー管理者（migration 0017） */
  is_super_admin?: boolean;
  /** 削除したメンバー（migration 0017） */
  disabled_at?: string | null;
};

export type Company = {
  id: string;
  name: string;
  status: string;
  session1_at: string | null;
  midcheck_at: string | null;
  session2_at: string | null;
  session3_at: string | null;
  grace_until: string | null;
  applied_at: string | null;
  contracted_at: string | null;
  paid_at: string | null;
  extension_until: string | null;
  generation_quota_month: number;
  generation_quota_grace: number;
  /** 解約後、ベレネッツが一時的にデータを見られるようにした期限（migration 0016） */
  reaccess_until?: string | null;
  /** 解約後の一時再アクセス中（requireCustomer が付ける。DBの列ではない） */
  reaccess?: boolean;
};

export async function requireUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile, error: profileErr } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
  // 読めなかっただけのときに「アカウント設定が完了していません」とサインイン画面へ戻さない（読み込み直しの画面 error.tsx を出す）
  if (profileErr) throw new Error("profiles.select failed: " + profileErr.code);
  if (!profile) redirect(loginErrorUrl("noprofile"));
  if (profile.disabled_at) {
    await supabase.auth.signOut();
    redirect(loginErrorUrl("disabled"));
  }
  return { supabase, user, profile: profile as Profile };
}

/** ベレネッツが「お客様の画面」を見るときの会社id（cookie）。面談中に、お客様と同じ画面を見ながら話すため */
export const VIEW_COOKIE = "ra_view_company";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function requireCustomer() {
  const ctx = await requireUser();
  if (ctx.profile.role === "operator") {
    // ベレネッツは、閲覧モードのときだけお客様の画面に入れる（読み取り専用）
    const id = (await cookies()).get(VIEW_COOKIE)?.value;
    if (!id || !UUID_RE.test(id)) redirect("/admin");
    // サーバアクション（書き込み）は閲覧モードでは止める。JSからの呼び出しには next-action ヘッダが、
    // JSが読み込まれる前のフォーム送信（ふつうのPOST）には content-type が付く。画面の表示（GET）にはどちらも無い
    const h = await headers();
    // サーバアクションの redirect のあと、同じリクエストで次の画面を作るときは content-type が残るが RSC ヘッダが付く（これは表示なので通す）
    if (h.get("next-action") || (h.get("content-type") && !h.get("rsc"))) redirect("/");
    const { data } = await ctx.supabase.from("companies").select("*").eq("id", id).maybeSingle();
    if (!data) redirect("/admin");
    return { ...ctx, profile: { ...ctx.profile, company_id: id }, company: data as Company, viewing: true as const };
  }
  if (!ctx.profile.company_id) redirect(loginErrorUrl("nocompany"));
  const { data, error } = await ctx.supabase.from("companies").select("*").eq("id", ctx.profile.company_id).maybeSingle();
  // 読めなかっただけのときに「会社が紐づいていません」とサインイン画面へ戻さない
  if (error) throw new Error("companies.select failed: " + error.code);
  // 解約した会社は、ベレネッツが再アクセスを許可するまで何も読めない（SQL 0047。会社の行も見えなくなる）。
  // 読めなかったときは、解約かどうかをサーバ側で確かめ、解約なら「閲覧の再開を依頼する」画面へ
  if (!data) {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const { data: c, error: cErr } = await createAdminClient().from("companies").select("status, reaccess_until").eq("id", ctx.profile.company_id).maybeSingle();
    if (cErr) throw new Error("companies.select(admin) failed: " + cErr.code);
    if (c?.status === "cancelled") redirect("/closed");
    redirect(loginErrorUrl("nocompany"));
  }
  let company = data as Company;
  if (company.status === "cancelled") {
    // 再アクセスの期間は「閲覧のみ」（猶予期間と同じ扱い：シートを見られ、Excelをダウンロードできる。書き込みはできない）
    if (company.reaccess_until && new Date(company.reaccess_until) > new Date()) company = { ...company, status: "grace", grace_until: company.reaccess_until, reaccess: true };
    else redirect("/closed"); // SQL 0047 を実行する前でも、画面は閉じる
  }
  return { ...ctx, company, viewing: false as const };
}

/** 契約前・猶予期間・編集終了・解約の会社は書き込めない（画面でフォームを隠すだけでなく、サーバ側でも止める） */
const READ_ONLY = new Set(["diagnosed", "grace", "locked", "cancelled"]); // grace：確認セッション③のあと1か月は閲覧・Excelダウンロードのみ（仕様 00）
export async function requireWritableCustomer() {
  const ctx = await requireCustomer();
  if (ctx.viewing) redirect("/");
  if (READ_ONLY.has(ctx.company.status)) redirect("/");
  return ctx;
}

export async function requireOperator() {
  const ctx = await requireUser();
  if (ctx.profile.role !== "operator") redirect("/");
  return { ...ctx, isSuper: !!ctx.profile.is_super_admin };
}

/** スーパー管理者だけが使える操作（メンバーの追加・削除・権限変更） */
export async function requireSuperAdmin() {
  const ctx = await requireOperator();
  if (!ctx.isSuper) redirect("/admin/members?error=" + encodeURIComponent("この操作はスーパー管理者だけができます"));
  return ctx;
}

/**
 * 担当者以外のメンバー（customer_member）か。仕様 00：メンバーは書き出し・修正・AIへの依頼はできるが、承認・確定・決定はできない。
 * メンバーの修正は「承認待ち」の状態で保存し、承認・決定・面談日程の選択・申し込みは担当者（customer_admin）だけが行う。
 */
export const isMember = (profile: { role: string }) => profile.role === "customer_member";
