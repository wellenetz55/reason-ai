"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { requireCustomer } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyOperators } from "@/server/notify";
import { cut } from "@/lib/limits";
import type { KeepResult } from "@/components/KeepForm";

// 結果はフォームの中に出す（KeepForm。できなかったときは書いた文と選んだ画像を欄に残す）。どの枝でも画面を描き直す（送信中の表示が残らないように）
const fail = (error: string): KeepResult => { revalidatePath("/report"); return { ok: false, error }; };

export async function sendErrorReport(formData: FormData): Promise<KeepResult> {
  const { company, user, supabase, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  // 改行をLFにそろえてから数える（欄の「5000字まで」と同じ数え方にする）
  const body = cut(String(formData.get("body") || "").trim(), 5000).trim();
  if (!body) return fail("本文が空です。何が起きたかを書いてから、もう一度押してください。");
  let screenshot_path: string | null = null;
  const file = formData.get("screenshot");
  // 画像は写真の形式だけ（SVG などは中にスクリプトを持てるため受け付けない）。1日の枚数にも上限を設ける（保管場所を埋められないように）
  const IMG_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }; // 保管場所が受け付ける形式と同じ（SQL 0024。GIF は受け付けない）
  const ext = file instanceof File ? IMG_EXT[file.type] : undefined;
  const { count: today } = await supabase.from("error_reports").select("id", { count: "exact", head: true }).eq("company_id", company.id).not("screenshot_path", "is", null).gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString());
  // 画像が選ばれていたのに添付できなかったときは、本文を送ったあとで理由を知らせる
  const picked = file instanceof File && file.size > 0;
  let shotNote: string | null = null;
  if (picked && !ext) shotNote = "本文は送りました。スクリーンショットは添付できませんでした（添付できるのは PNG・JPEG・WebP の画像だけです）。";
  else if (picked && (today ?? 0) >= 20) shotNote = "本文は送りました。スクリーンショットは、24時間に添付できる枚数の上限（20枚）に達しているため添付できませんでした。";
  else if (picked && file.size > 10 * 1024 * 1024) shotNote = "本文は送りました。スクリーンショットは大きすぎて添付できませんでした。";
  else if (picked && ext) {
    const path = `${company.id}/error-reports/${randomUUID()}.${ext}`;
    const { error } = await createAdminClient().storage.from("company-docs").upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type });
    if (!error) screenshot_path = path;
    else shotNote = "本文は送りました。スクリーンショットは添付できませんでした。必要なら、時間をおいて、ひとこと添えたレポートに付けてもう一度お送りください。";
  }
  const { error: insErr } = await supabase.from("error_reports").insert({
    company_id: company.id,
    user_id: user.id,
    page: cut(String(formData.get("page") || ""), 500) || null,
    user_agent: cut(String(formData.get("user_agent") || ""), 500) || null,
    body,
    screenshot_path,
  });
  if (insErr) {
    // データベースの生のエラー文はお客様に見せず、サーバの記録に残す（本文は残さない）。保管した画像は置きっぱなしにしない
    console.error("[report.sendErrorReport]", insErr.code);
    if (screenshot_path) await createAdminClient().storage.from("company-docs").remove([screenshot_path]).catch(() => {});
    return fail("レポートを送れませんでした。書いた文は欄に残しています。少し待って、もう一度「ベレネッツに送る」を押してください。");
  }
  // 短時間に何通も送られたときは、メールは最初の3通まで（レポートそのものは管理画面に全部残る）
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await supabase.from("error_reports").select("id", { count: "exact", head: true }).eq("company_id", company.id).gte("created_at", since);
  if ((count ?? 0) <= 3) await notifyOperators({ subject: `${company.name} からエラーレポート`, lines: [`${company.name} の担当者からエラーレポートが届きました。`, body.length > 300 ? body.slice(0, 300) + "…" : body, screenshot_path ? "スクリーンショットあり" : ""].filter(Boolean), path: `/admin/${company.id}` });
  revalidatePath("/report");
  if (shotNote) return { ok: true, notice: shotNote, warn: true };
  return { ok: true, notice: "レポートを送りました。下の「送信したレポート」のいちばん上に入っています。" };
}
