"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSuperAdmin } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { nl } from "@/lib/limits";

/** プロンプトを新版として保存し、有効化（旧版は残る） */
export async function savePrompt(formData: FormData) {
  await requireSuperAdmin();
  const key = String(formData.get("key") || "").trim();
  const body = String(formData.get("body") || "").trim();
  if (!key || !body) return;
  const admin = createAdminClient();
  const { data: last } = await admin.from("method_prompts").select("version").eq("key", key).order("version", { ascending: false }).limit(1).maybeSingle();
  const version = (last?.version ?? 0) + 1;
  // 先に新版を入れてから旧版を外す（入れるのに失敗しても、いま有効な版が残るように）。表の主キーは key と version（id の列は無い）
  const { error } = await admin.from("method_prompts").insert({ key, version, body, is_active: false });
  if (error) redirect("/admin/method?error=" + encodeURIComponent(`保存できませんでした：${error.message}`));
  const { data: on, error: onErr } = await admin.from("method_prompts").update({ is_active: true }).eq("key", key).eq("version", version).select("version");
  // 新版を有効にできなかったら、旧版は外さない（有効な版が1つも無くなり、AIが指示なしで答えるようになるため）
  if (onErr || !on?.length) { revalidatePath("/admin/method"); redirect("/admin/method?error=" + encodeURIComponent(`${key} の v${version} は保存しましたが、有効にできませんでした（前の版があれば、そのまま使われています）。少し待って、もう一度保存してください`)); }
  // 旧版を外せなくても、使うのは有効な版のうちいちばん新しいもの（loadPrompt）
  const { error: offErr } = await admin.from("method_prompts").update({ is_active: false }).eq("key", key).neq("version", version);
  if (offErr) console.error("savePrompt.off", offErr.code);
  revalidatePath("/admin/method");
  redirect("/admin/method?notice=" + encodeURIComponent(`${key} を v${version} として保存し、有効にしました`));
}

/** 固定文・問いを保存する・消す。結果を返し、画面の下に知らせる（別の画面へ送ると、同じ画面のほかの欄の書きかけが消えるため） */
export async function saveFixedText(formData: FormData): Promise<{ ok: boolean; error?: string; done?: string }> {
  await requireSuperAdmin();
  const key = String(formData.get("key") || "").trim();
  const body = nl(String(formData.get("body") || "")).trim();
  // 空の保存で消えないように、消すのは「消す」ボタン（delete=1）のときだけ
  const del = formData.get("delete") === "1";
  // できなかったときは画面を描き直さない（描き直しでも読めないと、欄ごと消えて書いた文が失われるため）。送信中の表示は ResultForm が戻す
  if (!key) return { ok: false, error: "保存できませんでした。画面を読み込み直してください。" };
  if (!del && !body) return { ok: false, error: "文が空なので、保存していません。消すときは「消す」を押してください。" };
  const admin = createAdminClient();
  const { error } = del
    ? await admin.from("method_fixed_texts").delete().eq("key", key)
    : await admin.from("method_fixed_texts").upsert({ key, body, updated_at: new Date().toISOString() });
  if (error) {
    console.error("saveFixedText", error.code);
    return { ok: false, error: del ? `${key} を消せませんでした。少し待って、もう一度お試しください。` : `${key} を保存できませんでした。書いた文は欄に残しています。少し待って、もう一度お試しください。` };
  }
  revalidatePath("/admin/method");
  return { ok: true, done: del ? `${key} を消しました。` : `${key} を保存しました。` };
}
