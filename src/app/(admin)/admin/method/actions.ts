"use server";
import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { nl } from "@/lib/limits";
import { fateOf, unseen } from "@/lib/editBase";

/** できなかったときは理由を返し、書いた文は欄に残す（MethodTextForm）。now：別の画面で変わっていて保存しなかったとき、いまの文 */
type Result = { ok: boolean; error?: string; done?: string; now?: string };
const MOVED = (key: string) => `この画面を開いたあとに、${key} が別の画面で保存されていたため、まだ保存していません。書いた文は欄に残しています。\nいまの文は、この画面を別のタブで開くと確かめられます。もう一度押すと、いまの文を、この欄の文で置き換えます。`;
const NO_CHANGE = (key: string) => `書き換えた所が無いため、${key} は変えていません。いまの文を出しています。`;

/** プロンプトを新版として保存し、有効化（旧版は残る） */
export async function savePrompt(formData: FormData): Promise<Result> {
  await requireSuperAdmin();
  const key = String(formData.get("key") || "").trim();
  const body = nl(String(formData.get("body") || "")).trim();
  if (!key) return { ok: false, error: "保存できませんでした。画面を読み込み直してください。" };
  if (!body) return { ok: false, error: "文が空なので、保存していません。" };
  const admin = createAdminClient();
  const NOT_SAVED = `${key} を保存できませんでした。書いた文は欄に残しています。少し待って、もう一度お試しください。`;
  const [{ data: last, error: lastErr }, { data: cur, error: curErr }] = await Promise.all([
    admin.from("method_prompts").select("version").eq("key", key).order("version", { ascending: false }).limit(1).maybeSingle(),
    admin.from("method_prompts").select("body").eq("key", key).eq("is_active", true).order("version", { ascending: false }).limit(1).maybeSingle(), // AIが使っている文（loadPrompt と同じ選び方）
  ]);
  if (lastErr || curErr) { console.error("savePrompt.read", lastErr?.code, curErr?.code); return { ok: false, error: NOT_SAVED }; }
  // 開いたあとに別の画面で新しい版が入っていたら、古い文をもとにした版で置き換えない
  const fate = fateOf(formData.get("seen_body"), cur?.body, body);
  if (fate === "moved") return { ok: false, now: cur?.body ?? "", error: MOVED(key) };
  if (fate === "keep") { revalidatePath("/admin/method"); return { ok: true, done: NO_CHANGE(key) }; }
  const version = (last?.version ?? 0) + 1;
  // 先に新版を入れてから旧版を外す（入れるのに失敗しても、いま有効な版が残るように）。表の主キーは key と version（id の列は無い）
  const { error } = await admin.from("method_prompts").insert({ key, version, body, is_active: false });
  if (error) { console.error("savePrompt", error.code); return { ok: false, error: NOT_SAVED }; }
  const { data: on, error: onErr } = await admin.from("method_prompts").update({ is_active: true }).eq("key", key).eq("version", version).select("version");
  // 新版を有効にできなかったら、旧版は外さない（有効な版が1つも無くなり、AIが指示なしで答えるようになるため）
  if (onErr || !on?.length) return { ok: false, error: `${key} の v${version} は保存しましたが、有効にできませんでした（前の版があれば、そのまま使われています）。書いた文は欄に残しています。少し待って、もう一度保存してください。` };
  // 旧版を外せなくても、使うのは有効な版のうちいちばん新しいもの（loadPrompt）
  const { error: offErr } = await admin.from("method_prompts").update({ is_active: false }).eq("key", key).neq("version", version);
  if (offErr) console.error("savePrompt.off", offErr.code);
  revalidatePath("/admin/method");
  return { ok: true, done: `${key} を v${version} として保存し、有効にしました。` };
}

/** 固定文・問いを保存する・消す。結果を返し、画面の下に知らせる（別の画面へ送ると、同じ画面のほかの欄の書きかけが消えるため） */
export async function saveFixedText(formData: FormData): Promise<Result> {
  await requireSuperAdmin();
  const key = String(formData.get("key") || "").trim();
  const body = nl(String(formData.get("body") || "")).trim();
  // 空の保存で消えないように、消すのは「消す」ボタン（delete=1）のときだけ
  const del = formData.get("delete") === "1";
  // できなかったときは画面を描き直さない（描き直しでも読めないと、欄ごと消えて書いた文が失われるため）。送信中の表示は ResultForm が戻す
  if (!key) return { ok: false, error: "保存できませんでした。画面を読み込み直してください。" };
  if (!del && !body) return { ok: false, error: "文が空なので、保存していません。消すときは「消す」を押してください。" };
  const admin = createAdminClient();
  const { data: cur, error: curErr } = await admin.from("method_fixed_texts").select("body").eq("key", key).maybeSingle();
  if (curErr) { console.error("saveFixedText.read", curErr.code); return { ok: false, error: `${key} を${del ? "消せません" : "保存できません"}でした。書いた文は欄に残しています。少し待って、もう一度お試しください。` }; }
  // 前の文はどこにも残らないので、開いたあとに別の画面で変わっていたら、上書きも消すこともしない
  const seen = formData.get("seen_body");
  // 消すときは、見ていない文を消さないよう、開いたときの文といまの文が同じかだけを見る
  const fate = del ? (cur && unseen(seen === null ? null : nl(String(seen)).trim(), nl(cur.body).trim()) ? "moved" : "write") : fateOf(seen, cur?.body, body);
  if (fate === "keep") { revalidatePath("/admin/method"); return { ok: true, done: NO_CHANGE(key) }; }
  if (fate === "moved") return { ok: false, now: cur?.body ?? "", error: del ? `この画面を開いたあとに、${key} が別の画面で保存されていたため、まだ消していません。\nいまの文は、この画面を別のタブで開くと確かめられます。消してよければ、もう一度押してください。` : MOVED(key) };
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
