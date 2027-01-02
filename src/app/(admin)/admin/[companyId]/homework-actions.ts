"use server";
import { revalidatePath } from "next/cache";
import { requireOperator } from "@/lib/session";
import { fateOf } from "@/lib/editBase";
import { toLocalInput } from "@/lib/meetings";
import type { KeepResult } from "@/components/KeepForm";

function readFields(formData: FormData) {
  const title = String(formData.get("title") || "").trim();
  const why = String(formData.get("why") || "").trim();
  const hint = String(formData.get("ask_whom_hint") || "").trim();
  const due = String(formData.get("due_at") || "").trim(); // "2026-10-20"（JST の日付）
  const pr = Number(formData.get("priority") || 1);
  return {
    title,
    why: why || null,
    ask_whom_hint: hint || null,
    // 期限はその日の終わり（JST 23:59）
    due_at: due ? new Date(`${due}T23:59:00+09:00`).toISOString() : null,
    priority: [1, 2, 3].includes(pr) ? pr : 1,
  };
}

/** 宿題を出す。顧客側の左メニューと「宿題」画面にすぐ出る。下の3つは、結果を別の画面へ送らずに返す（送ると会社ページが作り直され、質問への返事などの書きかけが消えるため） */
export async function createHomework(formData: FormData): Promise<KeepResult> {
  const { supabase } = await requireOperator();
  const companyId = String(formData.get("company_id"));
  const f = readFields(formData);
  if (!f.title) return { ok: false, error: "宿題の内容を入れてください" };
  const { error } = await supabase.from("homeworks").insert({ company_id: companyId, ...f });
  if (error) return { ok: false, error: "保存できませんでした：" + error.message };
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/homework");
  revalidatePath("/", "layout");
  return { ok: true, notice: "宿題を出しました。お客様の左メニューと「宿題」画面に表示されます。" };
}

type HwDone = { ok: boolean; error?: string; done?: string };
type HwNow = { title: string; why: string; ask_whom_hint: string; due_at: string; priority: string };

/** 未回答の宿題の内容・期限を直す。できなかったときは理由を返し、書いた文は欄に残す（HomeworkEdit）。now：別の画面で直されていて保存しなかったとき、いまの内容 */
export async function updateHomework(formData: FormData): Promise<{ ok: boolean; error?: string; now?: HwNow; done?: string }> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id"));
  const f = readFields(formData);
  if (!f.title) return { ok: false, error: "宿題の内容は空にできません。まだ保存していません。" };
  const NOT_SAVED = "宿題を保存できませんでした。書いた文は欄に残しています。少し待って、もう一度お試しください。";
  const CLOSED = "直せませんでした。お客様がすでに回答したか、別の画面で取り下げられた可能性があります。必要なら書いた文を写してから、画面を読み込み直してください。";
  const { data: cur, error: curErr } = await supabase.from("homeworks").select("title, why, ask_whom_hint, due_at, priority, status").eq("id", id).eq("company_id", companyId).maybeSingle();
  if (curErr) { console.error("updateHomework.read", curErr.code); return { ok: false, error: NOT_SAVED }; }
  if (cur?.status !== "open") return { ok: false, error: CLOSED };
  // 書き換えた欄だけを書く（開いたままの画面の古い内容で、別の画面で直した文や期限を元に戻さないため）
  const now: HwNow = { title: cur.title, why: cur.why ?? "", ask_whom_hint: cur.ask_whom_hint ?? "", due_at: cur.due_at ? toLocalInput(cur.due_at).slice(0, 10) : "", priority: String(cur.priority) };
  const keys = Object.keys(now) as (keyof HwNow)[];
  const fate = (k: keyof HwNow) => fateOf(formData.get(`seen_${k}`), now[k], String(formData.get(k) ?? ""));
  if (keys.some((k) => fate(k) === "moved")) return { ok: false, now, error: `この画面を開いたあとに、この宿題が別の画面で直されていたため、まだ保存していません。\nいまの宿題：「${now.title}」　効く場所：${now.why || "（なし）"}　誰に聞くか：${now.ask_whom_hint || "（なし）"}　期限：${now.due_at || "なし"}　大事さ：${"★".repeat(cur.priority)}\n書いた内容は欄に残しています（手を付けていない欄は、いまの内容に入れ替えました）。欄の内容でよければ、もう一度押してください。` };
  const patch = Object.fromEntries(keys.filter((k) => fate(k) === "write").map((k) => [k, f[k]]));
  if (Object.keys(patch).length) {
    const { data: upd, error } = await supabase.from("homeworks").update(patch).eq("id", id).eq("company_id", companyId).eq("status", "open").select("id");
    if (error) { console.error("updateHomework", error.code); return { ok: false, error: NOT_SAVED }; }
    if (!upd?.length) return { ok: false, error: CLOSED };
  }
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/homework");
  revalidatePath("/", "layout");
  return { ok: true, done: Object.keys(patch).length ? "宿題を直しました。" : "書き換えた所が無いため、宿題は変えていません。いまの内容を出しています。" };
}

/** 未回答の宿題を取り下げる（回答済み・パス済みは記録として残すので取り下げない） */
export async function withdrawHomework(formData: FormData): Promise<HwDone> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id"));
  const { data: del, error } = await supabase.from("homeworks").delete().eq("id", id).eq("company_id", companyId).eq("status", "open").select("id");
  if (!error && !del?.length) revalidatePath(`/admin/${companyId}`); // 開いたままの画面に、いまの状態を出す
  if (error || !del?.length) return { ok: false, error: error ? "取り下げられませんでした：" + error.message : "取り下げられませんでした。お客様がすでに回答した可能性があります" };
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/homework");
  revalidatePath("/", "layout");
  return { ok: true, done: "宿題を取り下げました。" };
}

/** 回答済み・パスの宿題をもう一度出す（前の回答は消さずに残し、顧客は書き直せる） */
export async function reopenHomework(formData: FormData): Promise<HwDone> {
  const { supabase } = await requireOperator();
  const id = String(formData.get("id"));
  const companyId = String(formData.get("company_id"));
  const { data: re, error } = await supabase.from("homeworks").update({ status: "open", answered_at: null }).eq("id", id).eq("company_id", companyId).neq("status", "open").select("id");
  if (!error && !re?.length) revalidatePath(`/admin/${companyId}`);
  if (error || !re?.length) return { ok: false, error: error ? "もう一度出せませんでした：" + error.message : "すでに未回答に戻っています" };
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/homework");
  revalidatePath("/", "layout");
  return { ok: true, done: "宿題をもう一度出しました（前の回答は残しています）。" };
}
