"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/session";
import { SEAL_SESSIONS } from "@/lib/seals";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const back = (companyId: string, q: string) => redirect(`/admin/${companyId}/seals?${q}`);

/** 読めなかったとき。「無い」とみなして続けると、仮封の印が付かない・記録のある封をだれでも解ける、が起きるため、何も変えずに止める */
const unread = (companyId: string, where: string, code: string | undefined, what: string) => {
  console.error(where, code);
  return back(companyId, "error=" + encodeURIComponent(`いまの内容を読み込めなかったため、${what}。少し待って、もう一度お試しください`));
};

/** 画面を開いたあとに、別の画面で封をした・し直した・解いたか（seen：画面に出ていた封の日時。無ければ空）。確かめずに進むと、封のあとに足した組まで、注意が出ないまま封の対象に入る */
const movedSeal = (formData: FormData, lockedAt: string | null | undefined) => { const seen = formData.get("seen"); return seen !== null && String(seen) !== (lockedAt ?? ""); };
const MOVED = "error=" + encodeURIComponent("この画面を開いたあとに、この封が別の画面で変わっていたため、まだ何もしていません。いまの封の状態を下に出しています。確かめてから、もう一度押してください");

/** 確認セッションの「封をする」。同じ確認セッションの封がすでにあれば、いまの時点で封をし直す（封より前にあった行が対象になる） */
export async function sealSession(formData: FormData) {
  const { supabase, user } = await requireOperator();
  const companyId = String(formData.get("company_id") ?? "");
  const key = String(formData.get("session") ?? "");
  const def = SEAL_SESSIONS.find((s) => s.key === key);
  if (!UUID.test(companyId) || !def) return;
  // 仮封：封をする列のうち、根拠の印が「事実」でない主張が残っているか
  let provisional = false;
  if (key !== "s1") {
    const [{ count: rowsHyp, error: rowsErr }, { count: brakesHyp, error: brakesErr }] = await Promise.all([
      supabase.from("sheet_rows").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("status", "active").not("because_phrase", "is", null).neq("because_tag", "fact"),
      supabase.from("brakes").select("id, sheet_rows!inner(company_id, status)", { count: "exact", head: true }).eq("sheet_rows.company_id", companyId).eq("sheet_rows.status", "active").eq("status", "active").not("counter_message", "is", null).neq("because_tag", "fact"),
    ]);
    if (rowsErr || brakesErr || rowsHyp === null || brakesHyp === null) return unread(companyId, "seal.provisional", rowsErr?.code ?? brakesErr?.code, "まだ封をしていません");
    provisional = rowsHyp + brakesHyp > 0;
  }
  // 封をし直すときは、同じ封を更新する（消して作り直すと、変更の記録まで消えるため）
  const rec = { columns: [...def.columns], is_provisional: provisional, locked_by: user.id, locked_at: new Date().toISOString() };
  const { data: ex, error: exErr } = await supabase.from("sheet_locks").select("id, locked_at").eq("company_id", companyId).eq("session", key).order("locked_at", { ascending: false }).limit(1).maybeSingle();
  if (exErr) return unread(companyId, "seal.existing", exErr.code, "まだ封をしていません");
  if (movedSeal(formData, ex?.locked_at)) return back(companyId, MOVED);
  const { error } = ex
    ? await supabase.from("sheet_locks").update(rec).eq("id", ex.id)
    : await supabase.from("sheet_locks").insert({ company_id: companyId, session: key, ...rec });
  if (error) return back(companyId, "error=" + encodeURIComponent(`封をできませんでした：${error.message}`));
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.seal", payload: { session: key, provisional } });
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/", "layout");
  back(companyId, "notice=" + encodeURIComponent(`${def.label}の封をしました${provisional ? "（仮封：根拠が「事実」でない主張は、お客様が理由なしで直せます）" : ""}`));
}

/** 封を解く（間違えて封をしたとき）。その封についた変更の記録は残る（SQL 0052） */
export async function unsealSession(formData: FormData) {
  const { supabase, user, isSuper } = await requireOperator();
  const companyId = String(formData.get("company_id") ?? "");
  const key = String(formData.get("session") ?? "");
  if (!UUID.test(companyId) || !SEAL_SESSIONS.some((s) => s.key === key)) return;
  // 押し間違いで封と記録が消えないように、確認のチェックを必須にする。記録がある封を解けるのはスーパー管理者だけ
  if (formData.get("confirm") !== "yes") return back(companyId, "error=" + encodeURIComponent("封を解くには、「封を解くことを確認しました」にチェックを入れてください"));
  const { data: locks, error: locksErr } = await supabase.from("sheet_locks").select("id, locked_at").eq("company_id", companyId).eq("session", key).order("locked_at", { ascending: false });
  if (locksErr) return unread(companyId, "unseal.locks", locksErr.code, "封を解いていません");
  if (movedSeal(formData, locks?.[0]?.locked_at)) return back(companyId, MOVED);
  const ids = (locks ?? []).map((l) => l.id);
  if (ids.length && !isSuper) {
    const { count, error: countErr } = await createAdminClient().from("sheet_lock_history").select("id", { count: "exact", head: true }).in("lock_id", ids);
    if (countErr || count === null) return unread(companyId, "unseal.history", countErr?.code, "封を解いていません");
    if (count > 0) return back(companyId, "error=" + encodeURIComponent("この封には変更の記録があるため、封を解けるのはスーパー管理者だけです（「いまの内容で封をし直す」なら記録は残ります）"));
  }
  const { error } = await supabase.from("sheet_locks").delete().eq("company_id", companyId).eq("session", key);
  if (error) return back(companyId, "error=" + encodeURIComponent(`封を解けませんでした：${error.message}`));
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: user.id, event: "admin.unseal", payload: { session: key } });
  revalidatePath(`/admin/${companyId}`);
  revalidatePath("/", "layout");
  back(companyId, "notice=" + encodeURIComponent("封を解きました"));
}
