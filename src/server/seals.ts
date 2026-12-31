import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sealOn, type Seal } from "@/lib/seals";
import { cut, nl } from "@/lib/limits";

/** その会社の封（新しい順） */
export async function loadSeals(supabase: SupabaseClient, companyId: string): Promise<Seal[]> {
  const { data, error } = await readSeals(supabase, companyId);
  if (error) console.error("sheet_locks.select", error.code);
  return (data ?? []) as Seal[];
}

const readSeals = (supabase: SupabaseClient, companyId: string) =>
  supabase.from("sheet_locks").select("id, session, columns, locked_at, is_provisional").eq("company_id", companyId).order("locked_at", { ascending: false });

/**
 * 書き換えてよいかを確かめるときの読み方。読めなかったときは例外にして、保存の前で止める
 * （「封が無い」として扱うと、封をした言葉が、理由も記録も無しに書き換わるため）。画面では callAction が受け止め、書いた文は欄に残る
 */
async function sealsForWrite(supabase: SupabaseClient, companyId: string): Promise<Seal[]> {
  const { data, error } = await readSeals(supabase, companyId);
  if (error) throw new Error("sheet_locks.select failed: " + error.code);
  return (data ?? []) as Seal[];
}

/**
 * 封をした列を変えてよいかを確かめ、変える場合は理由を記録する。
 * 封が無い・仮封・封より後に作った行なら true（記録なし）。
 * 封があるのに理由が空なら false（呼び出し側は何もしない）。理由があれば sheet_lock_history に残して true。
 */
type SealOpts = {
  supabase: SupabaseClient; companyId: string; userId: string; formData?: FormData;
  changes: { column: string; rowId: string | null; createdAt: string | null; before: string | null; after: string | null; tag?: string | null }[];
};

export async function sealGate(opts: SealOpts): Promise<boolean> {
  const r = await sealCheck(opts);
  if (r.ok) await r.record();
  return r.ok;
}

/**
 * sealGate の「確かめる」と「記録する」を分けたもの。ok が true なら変えてよい。
 * 呼び出し側は、本体の保存が済んだあとに record() を呼ぶ（保存に失敗したのに「変えた」という記録だけが残ったり、
 * 送り直して記録が2件になったりしないように）。記録するものが無いとき、record() は何もしない。
 */
export async function sealCheck(opts: SealOpts): Promise<{ ok: boolean; record: () => Promise<void> }> {
  const none = async () => {};
  // 空だった欄を埋めるのは「封をした言葉を変える」ことではないので、理由は要らない
  const real = opts.changes.filter((c) => nl(c.before).trim() !== "" && nl(c.before).trim() !== nl(c.after).trim());
  if (!real.length) return { ok: true, record: none };
  const seals = await sealsForWrite(opts.supabase, opts.companyId);
  const hits = real.map((c) => ({ c, s: sealOn(seals, c.column, c.createdAt, c.tag) })).filter((x) => x.s);
  if (!hits.length) return { ok: true, record: none };
  const reason = cut(String(opts.formData?.get("seal_reason") ?? "").trim(), 1000);
  if (!reason) return { ok: false, record: none };
  return { ok: true, record: async () => {
    // 変更の記録はベレネッツの表（お客様のロールでは書けない）。会社の行であることは呼び出し側で確かめ済み
    const { error } = await createAdminClient().from("sheet_lock_history").insert(hits.map(({ c, s }) => ({
      lock_id: s!.id, row_id: c.rowId, column_key: c.column, before_text: c.before, after_text: c.after, reason, changed_by: opts.userId,
    })));
    // 記録できなかったときは、サーバのログに残す（中身は書かない）
    if (error) console.error("sheet_lock_history.insert", error.code);
  } };
}

/** 行・ブレーキが封の対象か（理由つきの「直す」以外の操作を止めるため） */
export async function isSealed(supabase: SupabaseClient, companyId: string, column: string, createdAt: string | null, tag?: string | null): Promise<boolean> {
  return !!sealOn(await sealsForWrite(supabase, companyId), column, createdAt, tag);
}

/**
 * 封をした言葉を保存しなかったときに返す理由。別の画面へ送る（redirect）と、同じ画面でも作り直され、開いている編集欄の書いた文がすべて消えるので、
 * 呼び出し側は画面を描き直して（revalidatePath）この文を返し、編集欄を残す（描き直しで、理由の欄も出る）
 */
export const SEAL_NEEDS_REASON = "まだ保存していません。確認セッションで封をした言葉なので、文を変えるときは「変更の理由」が必要です。理由を書いてから、もう一度押してください。";
export const SEAL_ADMIN_ONLY = "まだ保存していません。確認セッションで封をした言葉は、担当者（主担当）の方だけが変えられます。変えたいときは、書いた文を写して、担当者の方にお伝えください。";

/**
 * 理由の入力なしに、決まった理由で封の変更を記録する（証拠がそろって「事実」に変えたときなど）。
 * 変更のあとの印（tag）で封の対象になるときだけ記録する。会社の行であることは呼び出し側で確かめ済みのこと
 */
export async function recordSealChange(supabase: SupabaseClient, companyId: string, userId: string,
  c: { column: string; rowId: string | null; createdAt: string | null; before: string | null; after: string | null; tag?: string | null }, reason: string) {
  const s = sealOn(await loadSeals(supabase, companyId), c.column, c.createdAt, c.tag);
  if (!s) return;
  await createAdminClient().from("sheet_lock_history").insert({ lock_id: s.id, row_id: c.rowId, column_key: c.column, before_text: c.before, after_text: c.after, reason, changed_by: userId });
}
