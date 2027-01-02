"use server";
import { redirect } from "next/navigation";
import { MAX, cut, nl } from "@/lib/limits";
import { revalidatePath } from "next/cache";
import { requireCustomer } from "@/lib/session";
import type { KeepResult } from "@/components/KeepForm";

const NOT_SAVED = "保存できませんでした。書いた文は欄に残してあります。少し待って、もう一度お試しください。";

/** 宿題に答える・パスする。できなかったときは理由を返し、書いた文は欄に残す（KeepForm） */
export async function answerHomework(formData: FormData): Promise<KeepResult & { /** 宿題の文が直されていて保存しなかったとき、いまの文 */ now?: string }> {
  const { supabase, company, user, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  const id = String(formData.get("id"));
  const mode = String(formData.get("mode"));
  const answer = cut(String(formData.get("answer") || "").trim(), MAX.answer);
  const askedWhom = cut(String(formData.get("asked_whom") || "").trim(), MAX.title);
  // 早く戻るときも画面を描き直す（送信中表示が残らないように）
  if (["diagnosed", "grace", "locked", "cancelled"].includes(company.status)) {
    revalidatePath("/homework");
    return { ok: false, error: "編集できる期間が終わったため、回答はできません。" };
  }
  if (!askedWhom || !answer) {
    revalidatePath("/homework");
    return { ok: false, error: !askedWhom ? "「誰に聞いたか」を入れてください。" : mode === "pass" ? "パスする理由を回答欄に書いてください。" : "回答を書いてください。" };
  }
  // 書いているあいだにベレネッツが宿題の文を直していたら、前の問いへの回答を、新しい問いの回答として保存しない（base_title が無い、更新前の画面から届いたときは確かめない）
  const seen = formData.get("base_title");
  if (seen !== null) {
    const { data: now, error: nowErr } = await supabase.from("homeworks").select("title, status").eq("id", id).eq("company_id", company.id).maybeSingle();
    if (nowErr) { revalidatePath("/homework"); return { ok: false, error: NOT_SAVED }; }
    if (now?.status === "open" && nl(now.title).trim() !== nl(String(seen)).trim()) {
      revalidatePath("/homework");
      return { ok: false, now: now.title, error: `書いているあいだに、ベレネッツがこの宿題の文を直したため、まだ保存していません。\nいまの宿題：「${now.title}」\n書いた文は欄に残しています。いまの宿題に合うかを確かめてから、もう一度押してください。` };
    }
  }
  const { data: saved, error } = await supabase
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
    .eq("status", "open") // 答えた・パスした宿題は上書きしない（古いタブ・二度押し）
    .select("id");
  // redirect だけでは左メニューを含む外枠が描き直されず、送信中の表示が残るので、先に描き直しを頼む
  revalidatePath("/homework");
  if (error) return { ok: false, error: NOT_SAVED };
  // 1件も変わらなかった（別のタブで先に答えた・パスした）ときは、保存したと言わない
  if (!saved?.length) redirect(`/homework?e=gone&hw=${encodeURIComponent(id)}`);
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "homework.answer" });
  // 答えた宿題は「済んだ宿題」（畳まれている）へ移るので、保存できたことを画面に出す
  redirect(`/homework?ok=${mode === "pass" ? "passed" : "answered"}&hw=${encodeURIComponent(id)}`);
}
