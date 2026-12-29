"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireCustomer } from "@/lib/session";
import { notifyOperators } from "@/server/notify";
import { setFlash } from "@/server/flash";
import { cut } from "@/lib/limits";

// 文は cookie で渡し、URLには印だけを載せる（決まった文だけ。お客様の文は混ぜない）
const fail = async (msg: string): Promise<never> => { await setFlash("ask", msg); redirect("/ask?error=1"); };

export async function askOperator(formData: FormData) {
  const { supabase, company, user, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  // 改行をLFにそろえてから数える（欄の「5000字まで」と同じ数え方にする）
  const body = cut(String(formData.get("body") || "").trim(), 5000).trim();
  if (!body) await fail("質問の文が空です。文を入れてから、もう一度押してください。");
  const { error } = await supabase.from("questions_to_operator").insert({ company_id: company.id, body, created_by: user.id });
  if (error) {
    // データベースの生のエラー文はお客様に見せず、サーバの記録に残す（本文は残さない）
    console.error("[ask.askOperator]", error.code);
    await fail("質問を残せませんでした。お手数ですが、時間をおいて、もう一度入力してお送りください。");
  }
  // 短時間に何通も送られたときは、メールは最初の3通まで（質問そのものは管理画面に全部残る）
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await supabase.from("questions_to_operator").select("id", { count: "exact", head: true }).eq("company_id", company.id).gte("created_at", since);
  if ((count ?? 0) <= 3) await notifyOperators({ subject: `${company.name} から質問があります`, lines: [`${company.name} の担当者から質問が届きました。`, body.length > 300 ? body.slice(0, 300) + "…" : body], path: `/admin/${company.id}` });
  revalidatePath("/ask");
  // 直前のエラーの印（?error=1）がURLに残っていても、古いエラー文が出直さないよう、印の無いURLへ戻す
  redirect("/ask");
}
