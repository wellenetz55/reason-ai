"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSuperAdmin } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";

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

export async function saveFixedText(formData: FormData) {
  await requireSuperAdmin();
  const key = String(formData.get("key") || "").trim();
  const body = String(formData.get("body") || "").trim();
  if (!key) return;
  const admin = createAdminClient();
  // 空の保存で消えないように、消すのは「消す」ボタン（delete=1）のときだけ
  if (formData.get("delete") === "1") await admin.from("method_fixed_texts").delete().eq("key", key);
  else if (!body) return;
  else await admin.from("method_fixed_texts").upsert({ key, body, updated_at: new Date().toISOString() });
  revalidatePath("/admin/method");
}
