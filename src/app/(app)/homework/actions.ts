"use server";
import { redirect } from "next/navigation";
import { MAX, cut } from "@/lib/limits";
import { revalidatePath } from "next/cache";
import { requireCustomer } from "@/lib/session";

export async function answerHomework(formData: FormData) {
  const { supabase, company, user, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  const id = String(formData.get("id"));
  const mode = String(formData.get("mode"));
  const answer = cut(String(formData.get("answer") || "").trim(), MAX.answer);
  const askedWhom = cut(String(formData.get("asked_whom") || "").trim(), MAX.title);
  // 早く戻るときも画面を描き直す（送信中表示が残らないように）
  if (["diagnosed", "grace", "locked", "cancelled"].includes(company.status)) {
    revalidatePath("/homework");
    return;
  }
  if (!askedWhom || !answer) {
    redirect(`/homework?e=${!askedWhom ? "whom" : mode === "pass" ? "pass" : "answer"}`);
  }
  const { error } = await supabase
    .from("homeworks")
    .update({
      status: mode === "pass" ? "passed" : "answered",
      answer: mode === "pass" ? null : answer,
      pass_reason: mode === "pass" ? answer : null,
      asked_whom: askedWhom,
      answered_by: user.id,
      answered_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("company_id", company.id)
    .eq("status", "open"); // 答えた・パスした宿題は上書きしない（古いタブ・二度押し）
  // 保存に失敗したら、黙って終わらせず画面に出す
  if (error) redirect("/homework?e=save");
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "homework.answer" });
  revalidatePath("/homework");
}
