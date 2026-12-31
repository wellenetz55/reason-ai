"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireCustomer } from "@/lib/session";
import { notifyOperators } from "@/server/notify";
import { cut } from "@/lib/limits";
import type { KeepResult } from "@/components/KeepForm";

// 結果はフォームの中に出す（KeepForm。できなかったときは書いた文を欄に残す）。どの枝でも画面を描き直す（送信中の表示が残らないように）
const fail = (error: string): KeepResult => { revalidatePath("/ask"); return { ok: false, error }; };

export async function askOperator(formData: FormData): Promise<KeepResult> {
  const { supabase, company, user, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  // 改行をLFにそろえてから数える（欄の「5000字まで」と同じ数え方にする）
  const body = cut(String(formData.get("body") || "").trim(), 5000).trim();
  if (!body) return fail("質問の文が空です。文を入れてから、もう一度押してください。");
  const { error } = await supabase.from("questions_to_operator").insert({ company_id: company.id, body, created_by: user.id });
  if (error) {
    // データベースの生のエラー文はお客様に見せず、サーバの記録に残す（本文は残さない）
    console.error("[ask.askOperator]", error.code);
    return fail("質問を残せませんでした。書いた文は欄に残しています。少し待って、もう一度「質問を残す」を押してください。");
  }
  // 短時間に何通も送られたときは、メールは最初の3通まで（質問そのものは管理画面に全部残る）
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await supabase.from("questions_to_operator").select("id", { count: "exact", head: true }).eq("company_id", company.id).gte("created_at", since);
  if ((count ?? 0) <= 3) await notifyOperators({ subject: `${company.name} から質問があります`, lines: [`${company.name} の担当者から質問が届きました。`, body.length > 300 ? body.slice(0, 300) + "…" : body], path: `/admin/${company.id}` });
  revalidatePath("/ask");
  return { ok: true, notice: "質問を残しました。下の一覧のいちばん上に「返事待ち」として入っています。" };
}
