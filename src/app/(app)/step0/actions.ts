"use server";
import { requireStage } from "@/server/stageGuard";
import { revalidatePath } from "next/cache";
import type { KeepResult } from "@/components/KeepForm";
// 登録の結果は、そのフォームの中に出す（KeepForm）。別の画面へは送らない（入れた文と、下の「御社の説明」の書きかけの文が消えるため）。どの枝でも画面は描き直す
const fail = (error: string): KeepResult => { revalidatePath("/step0"); return { ok: false, error }; };
const done = (notice: string, warn = false): KeepResult => { revalidatePath("/step0"); return { ok: true, notice, warn }; };
const short = (s: string, n = 40) => (cut(s, n).length < s.length ? `${cut(s, n)}…` : s);
import { randomUUID } from "node:crypto";
import { requireCustomer, isMember } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { LIMITS, MAX, cut, nl, oneLine, isOwnDocPath } from "@/lib/limits";
import { normalizeWebUrl } from "@/lib/url";
import { PROFILE_ITEMS, OWN_SOURCE, itemNow } from "@/lib/profileItems";
import { NO_CHANGE, unseen } from "@/lib/editBase";
import { draftProfile } from "@/server/profile";
import { aiGuard } from "@/server/aiGuard";

const KINDS = ["brochure", "sales_deck", "website", "recruit", "exhibition", "testimonial", "presentation", "other"] as const;
const MAX_BYTES = 25 * 1024 * 1024;

async function usage(supabase: Awaited<ReturnType<typeof requireCustomer>>["supabase"], companyId: string) {
  const { data, error } = await supabase.from("company_documents").select("storage_path, url, size_bytes").eq("company_id", companyId);
  if (error) { console.error("[step0.usage]", error.code); return null; } // 読めなかった（「0件」とは分ける）
  const docs = data ?? [];
  return {
    files: docs.filter((d) => d.storage_path).length,
    bytes: docs.reduce((a, d) => a + (d.size_bytes ?? 0), 0),
    urls: docs.filter((d) => d.url).length,
    texts: docs.filter((d) => !d.storage_path && !d.url).length,
  };
}
const BAD_URL = "URLの形式が正しくありません。URLを1つだけ、前後に説明を付けずに入れてください（例：https://www.example.co.jp）。";
/** 上限を確かめられなかったとき（0件とみなして通すと、上限を超えて登録できてしまう） */
const NO_COUNT = "いま登録されている数を確かめられなかったため、まだ登録していません。少し待って、もう一度お試しください。";
export async function getUsage() {
  const { supabase, company } = await requireCustomer();
  return usage(supabase, company.id);
}
const ALLOWED = ["application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain"];

function kindOf(v: FormDataEntryValue | null) {
  const k = String(v ?? "other");
  return (KINDS as readonly string[]).includes(k) ? k : "other";
}

/**
 * 大きなファイルは、サーバを通さずブラウザから保管場所へ直接送る（サーバの受け取り上限 約4.5MB を避けるため）。
 * ① prepareUpload で検査と送り先の発行 → ② ブラウザが送る → ③ finishUpload で記録。
 */
export async function prepareUpload(meta: { name: string; size: number; type: string }): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const { company, supabase, user } = await requireStage("step0");
  if (!meta?.name || !meta.size) return { ok: false, error: "ファイルを選んでください。" };
  if (meta.size > MAX_BYTES) return { ok: false, error: "ファイルが大きすぎます（25MBまで）。" };
  if (!ALLOWED.includes(meta.type)) return { ok: false, error: "このファイルの形式は登録できません（登録できるのは、PDF・画像〔PNG・JPG・WebP〕・テキスト〔.txt〕）。Word・Excel・PowerPoint の資料は、そのソフトの「PDFとして保存」でPDFにしてから上げるか、文章を「テキストを貼る」に貼ってください。" };
  const u = await usage(supabase, company.id);
  if (!u) return { ok: false, error: NO_COUNT };
  // 送り先だけ発行して登録まで済まなかったファイルも保管場所には残るので、実際に置かれているファイルの数・容量でも上限を確かめる
  const store = createAdminClient().storage.from("company-docs");
  const { data: stored } = await store.list(company.id, { limit: 1000 });
  // 登録まで済まずに残ったファイル（1時間以上前に置かれ、どの資料にも結びついていないもの）は片づけてから数える
  const { data: known, error: kErr } = await supabase.from("company_documents").select("storage_path").eq("company_id", company.id).not("storage_path", "is", null);
  const knownSet = new Set((known ?? []).map((k) => k.storage_path));
  const hourAgo = Date.now() - 3600_000;
  // 登録済みの一覧が読めなかったときは片づけない（空の一覧で比べると、登録済みのファイルまで消してしまうため）
  const candidates = kErr || !Array.isArray(known) ? [] : (stored ?? []).filter((o) => o.id && !knownSet.has(`${company.id}/${o.name}`) && new Date(o.created_at ?? Date.now()).getTime() < hourAgo);
  // 念のため：登録済みのファイルがあるのに、置かれているファイルが全部「結びついていない」と出たら、何かがおかしいので片づけない
  const orphans = knownSet.size > 0 && candidates.length === (stored ?? []).filter((o) => o.id).length ? [] : candidates;
  if (orphans.length) await store.remove(orphans.map((o) => `${company.id}/${o.name}`));
  const gone = new Set(orphans.map((o) => o.name));
  const files = (stored ?? []).filter((o) => o.id && !gone.has(o.name));
  const storedBytes = files.reduce((a, o) => a + Number((o.metadata as { size?: number } | null)?.size ?? 0), 0);
  // 送り先を発行しただけでまだ届いていないファイルも数える（発行だけを繰り返して上限を超えて置かれないように）。
  // 送り先の有効期限（2時間）のあいだは、申告された大きさは信用せず、上限いっぱい（25MB）で見込む
  const since = new Date(Date.now() - 2 * 3600_000).toISOString();
  const { data: recent } = await supabase.from("activity_log").select("event, payload").eq("company_id", company.id).in("event", ["step0.upload_url", "step0.file_removed"]).gte("created_at", since);
  const issued = (recent ?? []).filter((r) => r.event === "step0.upload_url");
  // 登録したあと取り下げたファイルは「まだ届いていない」に数えない（数えると、上限に達して取り下げても、2時間は代わりのファイルを上げられない）
  const removed = new Set((recent ?? []).filter((r) => r.event === "step0.file_removed").map((r) => (r.payload as { path?: string } | null)?.path));
  const storedNames = new Set(files.map((o) => `${company.id}/${o.name}`));
  const pending = issued.map((r) => r.payload as { path?: string; size?: number } | null).filter((x) => x?.path && !knownSet.has(x.path) && !storedNames.has(x.path) && !removed.has(x.path));
  if (issued.length >= 30) return { ok: false, error: "短い時間に多くのファイルを送ろうとしています。しばらく時間をおいてから、もう一度お試しください。" };
  const pendingBytes = pending.length * MAX_BYTES;
  const nFiles = Math.max(u.files, files.length) + pending.length, nBytes = Math.max(u.bytes, storedBytes) + pendingBytes;
  if (nFiles >= LIMITS.files || nBytes + meta.size > LIMITS.totalBytes) return { ok: false, error: "登録できるファイルの数か容量の上限に達しています。不要な資料を取り下げてください。" };
  // 保管場所のキーは英数字だけにする（日本語のキーを受け付けない環境があるため）。元の名前は記録の題名に残す
  const ext = (meta.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? "bin").toLowerCase();
  const path = `${company.id}/${randomUUID()}.${ext}`;
  const { data, error } = await createAdminClient().storage.from("company-docs").createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: "送り先を用意できませんでした。しばらくしてからもう一度お試しください。" };
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "step0.upload_url", payload: { path: data.path ?? path, size: meta.size } });
  return { ok: true, path: data.path ?? path, token: data.token };
}

export async function finishUpload(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const { company, user, supabase } = await requireStage("step0");
  const path = String(formData.get("path") || "");
  // prepareUpload が発行した形（自社フォルダ直下の uuid.拡張子）だけを受け付ける
  const re = new RegExp(`^${company.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.[a-z0-9]{1,5}$`);
  if (!re.test(path)) return { ok: false, error: "登録できませんでした。" };
  const { data: dup } = await supabase.from("company_documents").select("id").eq("company_id", company.id).eq("storage_path", path).maybeSingle();
  if (dup) return { ok: true };
  // 本当に保管場所に届いたかを確かめ、実際の大きさ・形式を使う
  const dir = path.slice(0, path.lastIndexOf("/"));
  const name = path.slice(path.lastIndexOf("/") + 1);
  const { data: objs } = await createAdminClient().storage.from("company-docs").list(dir, { search: name, limit: 5 });
  const obj = (objs ?? []).find((o) => o.name === name);
  if (!obj) return { ok: false, error: "ファイルが届いていません。もう一度お試しください。" };
  const meta = (obj.metadata ?? {}) as { size?: number; mimetype?: string };
  // 届いたファイルを登録せずに消すとき。「まだ届いていない」と数え続けないよう、消したことも記録する（prepareUpload）
  const discard = async () => {
    await createAdminClient().storage.from("company-docs").remove([path]);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "step0.file_removed", payload: { path } });
  };
  // 上限を、実際に届いた大きさでもう一度確かめる（超えていたら届いたファイルを消す）
  const u = await usage(supabase, company.id);
  if (!u) { await discard(); return { ok: false, error: NO_COUNT }; }
  if (u.files >= LIMITS.files || u.bytes + (meta.size ?? 0) > LIMITS.totalBytes) {
    await discard();
    return { ok: false, error: "登録できるファイルの数か容量の上限に達しています。不要な資料を取り下げてください。" };
  }
  const fileName = String(formData.get("file_name") || name).slice(0, 200);
  const { error: insErr } = await supabase.from("company_documents").insert({
    company_id: company.id,
    kind: kindOf(formData.get("kind")),
    title: cut(String(formData.get("title") || fileName).trim() || fileName, MAX.title),
    storage_path: path,
    mime_type: meta.mimetype ?? String(formData.get("file_type") || ""),
    size_bytes: meta.size ?? Number(formData.get("file_size") || 0),
    uploaded_by: user.id,
  });
  if (insErr) {
    await discard();
    return { ok: false, error: "登録できませんでした。もう一度お試しください。" };
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "doc.upload" });
  revalidatePath("/step0");
  return { ok: true };
}

/** URL を登録（Webサイト・採用ページ・レビューなど） */
export async function addUrl(formData: FormData): Promise<KeepResult> {
  const { company, user, supabase } = await requireStage("step0");
  const raw = String(formData.get("url") || "").trim();
  if (!raw) return fail("URLが空です。URLを入れてから「登録する」を押してください。");
  const url = normalizeWebUrl(raw);
  if (!url) return fail(`${BAD_URL}URLが2つ以上あるときは、1つずつ登録してください。`);
  const u = await usage(supabase, company.id);
  if (!u) return fail(NO_COUNT);
  if (u.urls >= LIMITS.urls) return fail("登録できるURLの数の上限に達しています。");
  const title = cut(String(formData.get("title") || url).trim() || url, MAX.title);
  const { error: insErr } = await supabase.from("company_documents").insert({
    company_id: company.id,
    kind: kindOf(formData.get("kind")),
    title,
    url,
    uploaded_by: user.id,
  });
  if (insErr) {
    console.error("[step0.addUrl]", insErr.message);
    return fail("登録できませんでした。時間をおいてもう一度お試しください。");
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "doc.url" });
  return done(`URLを登録しました：${short(title)}`);
}

/** テキストを貼り付けて登録（議事録・営業トーク・メモなど） */
export async function addText(formData: FormData): Promise<KeepResult> {
  const { company, user, supabase } = await requireStage("step0");
  const whole = nl(String(formData.get("text") || "").trim());
  const text = cut(whole, MAX.pasted);
  if (!text) return fail("貼り付けるテキストが空です。文章を入れてから「登録する」を押してください。");
  const u = await usage(supabase, company.id);
  if (!u) return fail(NO_COUNT);
  if (u.texts >= LIMITS.texts) return fail("登録できるテキストの数の上限に達しています。");
  // 名前が空（空白だけも）なら冒頭30字。改行は空白にし、続きがあるときは「…」を付ける（語の途中で終わった、意味の分からない名前に見えないように）
  const title = oneLine(formData.get("title"), MAX.title) || short(oneLine(text, MAX.title), 30);
  const { error: insErr } = await supabase.from("company_documents").insert({
    company_id: company.id,
    kind: kindOf(formData.get("kind")),
    title,
    text_content: text.slice(0, 200_000),
    uploaded_by: user.id,
  });
  if (insErr) {
    console.error("[step0.addText]", insErr.message);
    return fail("登録できませんでした。時間をおいてもう一度お試しください。");
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "doc.text" });
  // 上限を超えた分は登録していない。黙って切らず、分けて貼るよう知らせる
  if (whole.length > MAX.pasted) return done(`長いテキストのため、先頭の5万字だけを登録しました（全体は${whole.length.toLocaleString("ja-JP")}字）。続きは分けて、もう1件として貼ってください。`, true);
  return done(`テキストを登録しました（${text.length.toLocaleString("ja-JP")}字）：${short(title.replace(/\s+/g, " "))}`);
}

/** 資料を取り下げる（ファイルも削除）。できなかったときは理由を返す */
export async function removeDocument(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const { company, user, supabase, profile } = await requireStage("step0");
  if (isMember(profile)) { revalidatePath("/step0"); return { ok: false, error: "資料の取り下げは担当者が行います。" }; } // 資料の取り下げ（ファイルも消える）は担当者だけ
  const id = String(formData.get("id"));
  const NOT_REMOVED = "取り下げられませんでした。少し待って、もう一度お試しください。";
  const { data: doc, error: docErr } = await supabase.from("company_documents").select("id, storage_path").eq("id", id).eq("company_id", company.id).maybeSingle();
  // 読めなかっただけのときは、取り下げ済みとみなさない（一覧に残ったまま、何も起きなかったように見えるため）
  if (docErr) { console.error("[step0.removeDocument.read]", docErr.code); return fail(NOT_REMOVED); }
  if (!doc) { revalidatePath("/step0"); return { ok: true }; } // 別のタブで先に取り下げた資料。画面を描き直して、一覧から消す（送信中の表示が残らないように）
  // 最後の1件を取り下げると STEP 0 が空になり、STEP 1 以降が開けなくなる。御社の説明を1項目も承認していなければ止める
  const [{ count: docs, error: docsErr }, { count: items, error: itemsErr }] = await Promise.all([
    supabase.from("company_documents").select("id", { count: "exact", head: true }).eq("company_id", company.id),
    supabase.from("profile_items").select("key", { count: "exact", head: true }).eq("company_id", company.id).in("status", ["approved", "fixed"]),
  ]);
  if (docsErr || itemsErr) return fail(NOT_REMOVED); // 数を読めないと、ほかに資料があっても「これが最後の資料です」と出るため
  if (company.status !== "onboarding" && (docs ?? 0) <= 1 && (items ?? 0) === 0) return fail("これが最後の資料です。取り下げると STEP 1 以降が開けなくなるので、先に差し替える資料を登録するか、御社の説明を1項目以上承認してから取り下げてください。");
  // 記録を先に消し、消せたときだけファイルを消す（逆の順だと、記録を消せなかったとき、開けない資料だけが一覧に残るため）
  const { data: gone, error } = await supabase.from("company_documents").delete().eq("id", doc.id).select("id");
  revalidatePath("/step0");
  if (error || !gone?.length) {
    if (error) console.error("[step0.removeDocument]", error.message);
    return { ok: false, error: NOT_REMOVED };
  }
  if (isOwnDocPath(company.id, doc.storage_path)) {
    // ファイルだけ残ったときは、次にファイルを上げるときに片づく（prepareUpload）
    const { error: rmErr } = await createAdminClient().storage.from("company-docs").remove([doc.storage_path]);
    if (rmErr) console.error("[step0.removeDocument.file]", rmErr.message);
    // 取り下げたファイルを「送り先を発行しただけで、まだ届いていないファイル」と数えないための記録（prepareUpload）
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "step0.file_removed", payload: { path: doc.storage_path } });
  }
  return { ok: true };
}

// ---------- 御社の説明（profile_items） ----------

/** 承認したAIの文を「戻す」で下書きに戻したときの印（元の出所はこのあとに続ける） */
const APPROVED_MARK = "承認した文";
const isKept = (src: string | null | undefined) => src === OWN_SOURCE || String(src ?? "").startsWith(APPROVED_MARK);

/** 資料から AI が下書きを作る。承認済み・直した・保留の項目は上書きしない */
export async function requestProfileDraft() {
  const { supabase, company, user } = await requireStage("step0");
  const res = await aiGuard(supabase, company.id, user.id, "profile.draft", () => draftProfile(company.id, company.name));
  if (!res) { revalidatePath("/step0"); return; }
  const { items, skipped, errors, partial } = res;
  // 下書きが1項目も出なかったとき（読める資料が無い・AIが全項目を空で返した）は、成功として黙って終わらせず、その旨を画面に出す。
  // いまある下書きも空で上書きしない
  if (!items.some((i) => String(i.draft ?? "").trim())) {
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.draft.error", payload: { msg: res.materialCount === 0 ? "no_text" : "empty" } });
    revalidatePath("/step0");
    return;
  }
  const { data: existing, error: existingErr } = await supabase.from("profile_items").select("key, status, source").eq("company_id", company.id);
  // いまの項目を読めなかったときは書かない（承認済み・直した項目が無いものとして扱い、AIの下書きで上書きして承認も外してしまうため）
  if (existingErr) {
    console.error("profile.draft.read", existingErr.message);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.draft.error", payload: { msg: "error" } });
    revalidatePath("/step0");
    return;
  }
  // 承認・直した・保留の項目に加え、「戻す」で下書きに戻した御社の文も上書きしない
  const locked = new Set((existing ?? []).filter((e) => ["approved", "fixed", "held"].includes(e.status) || isKept(e.source)).map((e) => e.key));
  const rows = items.filter((i) => !locked.has(i.key)).map((i) => ({
    company_id: company.id, key: i.key, draft: i.draft || null, tag: i.tag || "hypothesis", source: i.source || null,
    status: i.draft ? "draft" : "empty", updated_at: new Date().toISOString(),
  }));
  if (rows.length) {
    const { error } = await supabase.from("profile_items").upsert(rows, { onConflict: "company_id,key" });
    // 保存に失敗したら「下書きを入れました」と出さず、失敗として画面に出す
    if (error) {
      console.error("profile.draft.save", error.message);
      await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.draft.error", payload: { msg: "error" } });
      revalidatePath("/step0");
      return;
    }
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.draft", payload: { n: rows.length, filled: rows.filter((r) => r.draft).length, skipped, errors, partial } });
  revalidatePath("/step0");
}

/** now：編集欄を開いているあいだに内容が変わっていて保存しなかったとき、いま保存されている内容 */
type ItemResult = { ok: boolean; error?: string; now?: { text: string; pending: string } };

/**
 * 項目ごとの 直す／承認／保留、B の回答。
 * できなかったときは理由を返し、押した項目のすぐ下に出す（別の画面へ飛ばすと、書いた文が消えるため）。どの枝でも画面は描き直す
 */
export async function reviewProfileItem(formData: FormData): Promise<ItemResult> {
  const res = await doReviewProfileItem(formData);
  revalidatePath("/step0");
  return res;
}

const NOT_SAVED = { ok: false, error: "保存できませんでした。少し待って、もう一度お試しください。" };
const EMPTY_TEXT = { ok: false, error: "文が空です。文を入れてから、もう一度押してください。" };

async function doReviewProfileItem(formData: FormData): Promise<ItemResult> {
  const { supabase, company, user, profile } = await requireStage("step0");
  const key = String(formData.get("key"));
  const action = String(formData.get("action")); // approve | fix | hold | answer | reopen
  const after = cut(String(formData.get("after") || "").trim(), MAX.profile);
  // 決まった項目だけ受け付ける。「一言で言うと」など固定の項目はここでは変えない
  const def = PROFILE_ITEMS.find((d) => d.key === key);
  if (!def || def.fixed) return { ok: true };
  const { data: cur, error: curErr } = await supabase.from("profile_items").select("*").eq("company_id", company.id).eq("key", key).maybeSingle();
  // いまの内容が読めなかったときは進めない（確定した文が無いものとして扱い、消してしまうため）
  if (curErr) { console.error("[step0.reviewProfileItem.read]", curErr.message); return NOT_SAVED; }
  // 編集欄を開いているあいだ（または画面を開いたあと）に、別の人が直した・AIの下書きが付いた・メンバーの修正案が届いたときは、
  // 知らせなしに上書きしない・消さない。送られた文がいまの文と同じなら止めない
  // 「見送る」「戻す」は、見ていないメンバーの修正案が消えるときだけ止める
  const noText = action === "dismiss" || action === "reopen";
  if (noText || ((action === "fix" || action === "answer") && after)) {
    const now = itemNow(def, cur);
    const same = (s: string) => cut(nl(s).trim(), MAX.profile) === after;
    const textMoved = !noText && unseen(formData.get("base_text"), now.text) && !same(now.text);
    const pendingMoved = !!now.pending && unseen(formData.get("base_pending"), now.pending) && !same(now.pending);
    if (textMoved || pendingMoved) {
      const what = `${textMoved ? `いま保存されている文：「${now.text || "（空）"}」\n` : ""}${pendingMoved ? `メンバーの修正案（承認待ち）：「${now.pending}」\n` : ""}`;
      if (!formData.get("editing")) return { ok: false, error: `この項目は、別の画面で先に変わっていたため、まだ何も変えていません。\n${what}いま出ている内容を確かめてから、もう一度お選びください。` };
      return { ok: false, now, error: `編集欄を開いているあいだに、この項目の内容が変わっていたため（AIの下書きが付いた、または別の画面で直された）、まだ保存していません。\n${what}御社が書き換えた文はそのまま残しています（書き換えていなかったときは、いまの文に入れ替えました）。もう一度押すと、上の欄の内容で保存します${now.pending ? "（メンバーの修正案は、この内容に置き換わります）" : ""}。` };
    }
  }
  const patch: Record<string, unknown> = { company_id: company.id, key, updated_at: new Date().toISOString() };
  // メンバーは承認・保留・戻すができない。直した文・答えは担当者の承認待ちとして残す。
  // 承認・修正済みの項目なら、確定した文（value）と状態はそのままにして、修正案を draft に置く（STEP 0 が空になって先が閉じることも、確定した文が消えることもない）
  if (isMember(profile)) {
    if (action !== "fix" && action !== "answer") return { ok: true };
    if (!after) return EMPTY_TEXT;
    // AIの下書きを何も書き換えずに保存したときは、「御社の修正案」に変えない（御社が書いていない文が、承認のあと「事実」になるため）
    if (!cur?.value && cur?.draft && cur.source !== OWN_SOURCE && def.group === "A" && after === cut(nl(cur.draft).trim(), MAX.profile)) return { ok: false, error: NO_CHANGE };
    const settled = ["approved", "fixed"].includes(cur?.status ?? "") || !!cur?.value; // 保留中でも確定した文があれば消さない
    const { error } = await supabase.from("profile_items").upsert(settled
      ? { ...(cur ?? {}), ...patch, draft: after }
      : { ...(cur ?? {}), ...patch, draft: after, value: null, status: "draft", source: OWN_SOURCE, ...(action === "answer" ? { tag: "fact" } : {}) }, { onConflict: "company_id,key" });
    if (error) { console.error("[step0.reviewProfileItem]", error.message); return NOT_SAVED; }
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.review" });
    return { ok: true };
  }
  // 保留・戻すで、承認・修正済みの最後の1項目を外すと STEP 0 が空になり、プログラムの途中で STEP 1 以降が開けなくなる。資料も無ければ止める
  if ((action === "hold" || action === "reopen") && company.status !== "onboarding" && ["approved", "fixed"].includes(cur?.status ?? "")) {
    const [{ count: docs, error: docsErr }, { count: items, error: itemsErr }] = await Promise.all([
      supabase.from("company_documents").select("id", { count: "exact", head: true }).eq("company_id", company.id),
      supabase.from("profile_items").select("key", { count: "exact", head: true }).eq("company_id", company.id).in("status", ["approved", "fixed"]),
    ]);
    if (docsErr || itemsErr) return NOT_SAVED; // 数を読めないと、ほかに資料や項目があっても「これが最後の項目です」と出るため
    if ((docs ?? 0) === 0 && (items ?? 0) <= 1) return { ok: false, error: "これが承認・修正済みの最後の項目です。外すと STEP 1 以降が開けなくなるので、先に資料を登録するか、別の項目を承認してから操作してください。" };
  }
  if (action === "approve") {
    // 画面で見ていた下書きと、いまの下書きが違う（別のタブで作り直された）ときは承認しない
    if (nl(String(formData.get("shown") ?? "")) !== nl(cur?.draft)) return { ok: false, error: "この項目は、別の画面で先に変わっていました。いま出ている文を確かめてから、もう一度お選びください。" };
    patch.value = cur?.draft ?? null; patch.status = "approved";
  }
  // 直す・答える（メンバーの修正案を採用するときも、この文で直す）。下書きは空にする（承認・修正済みの項目に残った下書き＝メンバーの修正案、と見分けるため）
  else if (action === "fix" || action === "answer") { if (!after) return EMPTY_TEXT; patch.value = after; patch.draft = null; patch.status = "fixed"; patch.source = OWN_SOURCE; if (action === "answer") patch.tag = "fact"; }
  // メンバーの修正案を見送る（確定した文はそのまま）
  else if (action === "dismiss") { if (!["approved", "fixed"].includes(cur?.status ?? "") && !cur?.value) return { ok: true }; patch.draft = null; }
  else if (action === "hold") { patch.status = "held"; }
  // 戻す：自分で書いた（または承認した）文は残す
  // 戻す：確定・承認した文は消さずに下書きへ戻す（状態は「下書き」。もう一度承認・修正できる）
  else if (action === "reopen") {
    const keep = cur?.value ?? cur?.draft ?? null; patch.draft = keep; patch.value = null; patch.status = keep ? "draft" : "empty";
    // 御社が直した文を戻したときは「御社が書いた文」、承認したAIの文なら元の出所を残したまま印をつけ、AIの作り直しで上書きされないようにする
    if (cur?.value) patch.source = cur.status === "fixed" || cur.source === OWN_SOURCE ? OWN_SOURCE : (String(cur.source ?? "").startsWith(APPROVED_MARK) ? cur.source : `${APPROVED_MARK}${cur.source ? `・${cur.source}` : ""}`);
  }
  const { error } = await supabase.from("profile_items").upsert({ ...(cur ?? {}), ...patch }, { onConflict: "company_id,key" });
  if (error) { console.error("[step0.reviewProfileItem]", error.message); return NOT_SAVED; }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "profile.review" });
  return { ok: true };
}

/** 競合他社を登録（最大3社＋参考1社）。会社名は必須、商品・サービス名とURLは任意 */
export async function addCompetitor(formData: FormData): Promise<KeepResult> {
  const { company, user, supabase } = await requireStage("step0");
  const name = cut(String(formData.get("name") || "").trim(), MAX.title);
  const product = cut(String(formData.get("product") || "").trim(), MAX.title);
  const raw = String(formData.get("website") || "").trim();
  const isReference = formData.get("is_reference") === "1";
  if (!name) return fail("競合の会社名を入れてください。");
  const website = raw ? normalizeWebUrl(raw) : null;
  if (raw && !website) return fail(BAD_URL);
  const { data: ex, error: exErr } = await supabase.from("competitors").select("id, is_reference, name").eq("company_id", company.id);
  if (exErr) { console.error("[step0.addCompetitor.read]", exErr.code); return fail(NO_COUNT); }
  if ((ex ?? []).some((c) => c.name.trim() === name)) return fail("同じ名前の競合がすでに登録されています。");
  const n = (ex ?? []).filter((c) => c.is_reference === isReference).length;
  if (!isReference && n >= 3) return fail("競合は3社までです。参考にしたい会社は「参考」として1社入れられます。");
  if (isReference && n >= 1) return fail("参考の会社は1社までです。");
  const { error } = await supabase.from("competitors").insert({ company_id: company.id, name, product: product || null, website, is_reference: isReference, created_by: user.id });
  if (error) {
    // データベースの生のエラー文はお客様に見せず、サーバの記録に残す
    console.error("[step0.addCompetitor]", error.message);
    return fail("登録できませんでした。時間をおいてもう一度お試しください。続く場合は「ベレネッツに質問を残す」からお知らせください。");
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "competitor.add", payload: { name, reference: isReference } });
  return done(`${isReference ? "参考の会社" : "競合"}を登録しました：${short(name)}`);
}

/** 競合を外す。外せなかったときは理由を返す */
export async function removeCompetitor(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const { company, user, supabase, profile } = await requireStage("step0");
  if (isMember(profile)) { revalidatePath("/step0"); return { ok: false, error: "競合を外す操作は担当者が行います。" }; } // 競合を外すのは担当者だけ
  const id = String(formData.get("id") || "");
  const { data: gone, error } = await supabase.from("competitors").delete().eq("id", id).eq("company_id", company.id).select("id");
  if (error) {
    console.error("[step0.removeCompetitor]", error.message);
    revalidatePath("/step0");
    return { ok: false, error: "外せませんでした。少し待って、もう一度お試しください。" };
  }
  // 別の画面で先に外されていたとき（1行も消えなかった）は、記録を二重に残さない
  if (gone?.length) await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "competitor.remove", payload: { id } });
  revalidatePath("/step0");
  return { ok: true };
}
