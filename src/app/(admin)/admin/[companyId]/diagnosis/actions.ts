"use server";
import { stripHonorific } from "@/lib/personName";
import { listAllUsers } from "@/server/users";
import { revalidatePath } from "next/cache";
import { requireOperator } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { cut } from "@/lib/limits";
import { oneMonthLaterJst } from "@/lib/applyBy";
import { unpublishIfDiagnosed } from "@/server/unpublish";
import type { DiagnosisSaved } from "@/components/DiagnosisForm";
import type { KeepResult } from "@/components/KeepForm";

const jst = (local: string) => (local ? new Date(`${local}:00+09:00`).toISOString() : null);
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
/** 顧客側で自動で付く前置き・カギ括弧を、入力から取り除く（二重表示を防ぐ） */
const strip = (v: string, prefixes: string[]) => {
  let t = v.trim();
  for (const p of prefixes) if (t.startsWith(p)) t = t.slice(p.length).replace(/^[、,\s]+/, "");
  // 全体が1組のカギ括弧で囲まれているときだけ外す（文中の「速さ」と「品質」などは残す）
  const m = /^「([^「」]*)」$/.exec(t) ?? /^『([^『』]*)』$/.exec(t) ?? /^"([^"]*)"$/.exec(t);
  return (m ? m[1] : t).trim();
};

/** 診断結果を保存（公開はしない）。できなかったときは理由を返す（別の画面へ送ると、書いた文が欄から消えるため） */
export async function saveDiagnosis(formData: FormData): Promise<DiagnosisSaved> {
  const { supabase, user } = await requireOperator();
  const companyId = s(formData, "company_id");
  const path = `/admin/${companyId}/diagnosis`;
  const { data: cur, error: curErr } = await createAdminClient().from("diagnosis_results").select("published_at, updated_at, expires_at, candidate_dates").eq("company_id", companyId).maybeSingle();
  // いまの内容を読めないまま進むと、別の画面の内容を上書きしたり、公開中の結果の締め切りが無くなったりする
  if (curErr) { console.error("saveDiagnosis.read", curErr.code); return { ok: false, error: "いまの内容を読み込めなかったため、まだ保存していません（書いた文は残しています）。少し待って、もう一度お試しください。" }; }
  // 画面を開いたあとに、別の画面での保存・AIの下書きで内容が変わっていたら、古い欄の内容（空の欄も）で丸ごと上書きしない
  const base = formData.get("base"), was = formData.get("expires_was");
  const at = (v: unknown) => new Date(String(v ?? "") || 0).getTime();
  // リセットで消した結果を、古い画面の欄から知らせなしに書き戻さない
  if (!cur && base) {
    revalidatePath(path);
    return { ok: false, base: "", error: "この画面を開いたあとに、診断の結果が消されていたため（会社ページの「リセット」など）、まだ保存していません。書いた文は欄に残しています（欄に手を付けていなかったときは、空に戻しました）。\nもう一度「保存する」を押すと、この画面の欄の内容で新しく保存します。" };
  }
  // 期限は、公開・招待の操作でも変わる（保存の時刻は変わらない）ので、別に比べる
  if (cur && ((base !== null && at(base) !== at(cur.updated_at)) || (was !== null && at(was) !== at(cur.expires_at)))) {
    revalidatePath(path);
    const declined = !(cur.candidate_dates as string[] | null)?.length && [1, 2, 3].some((i) => s(formData, `date${i}`));
    return { ok: false, base: cur.updated_at, error: `この画面を開いたあとに、診断の結果か期限が変わっていたため（別の画面での保存・公開、AIの下書き、お客様の操作など）、まだ保存していません。書いた文は欄に残しています（欄に手を付けていなかったときは、いまの内容に入れ替えました。期限が変わっていたときは、期限の欄もいまの期限にしました）。\n${declined ? "いま、キックオフ候補日は保存されていません（お客様が「すべての日程が難しい」を選ぶと、候補日は外れます）。欄にあるのが断られた日なら、空にするか、新しい日に直してください。\n" : ""}いま保存されている内容は、この画面を別のタブで開くと確かめられます。もう一度「保存する」を押すと、いまの内容を、この画面の欄の内容で置き換えます（空の欄は空になります）。` };
  }
  const dropped: string[] = [];
  const seeds = [1, 2, 3].map((i) => ({ feature: strip(s(formData, `seed${i}_feature`), ["御社は"]), experience: strip(s(formData, `seed${i}_experience`), ["だから、お客様は", "だから お客様は", "だから"]), tag: s(formData, `seed${i}_tag`) || "hypothesis" })).filter((x, i) => {
    if (!x.feature && x.experience) dropped.push(`候補${i + 1}（「〜できる」が空）`);
    return x.feature;
  });
  const brakes = [1, 2].map((i) => ({ kind: s(formData, `brake${i}_kind`), words: strip(s(formData, `brake${i}_words`), []) })).filter((x) => x.words);
  const fit = [1, 2, 3].map((i) => ({ condition: s(formData, `fit${i}_condition`), quote: s(formData, `fit${i}_quote`) })).filter((x, i) => {
    if (!x.condition && x.quote) dropped.push(`適合理由${i + 1}（条件が未選択）`);
    return x.condition;
  });
  const claims = [1, 2, 3].map((i) => s(formData, `comp_claim${i}`)).filter(Boolean);
  const compName = s(formData, "comp_name");
  if (!compName && claims.length) dropped.push("競合の訴求（競合名が空）");
  if (compName && !claims.length) dropped.push("競合（訴求が空のため顧客側には出ません）");
  const competitor = compName && claims.length ? { name: compName, claims } : null;
  const dates = [1, 2, 3].map((i) => jst(s(formData, `date${i}`))).filter(Boolean);
  const expiresLocal = s(formData, "expires_at");
  // 公開中に期限を空にして保存したときは、締め切りが無くならないよう、公開から1か月を入れ直す（画面の「◯月◯日まで」と申し込みの締め切りを同じにする）
  let expiresAt: string | null = expiresLocal ? jst(expiresLocal) : null;
  if (!expiresAt && cur?.published_at) {
    // 公開から1か月がもう過ぎていれば、いまから1か月にする（公開し直したときと同じ。空にして保存＝締め切りを開け直す）
    const cand = oneMonthLaterJst(cur.published_at);
    expiresAt = new Date(cand) < new Date() ? oneMonthLaterJst(new Date().toISOString()) : cand;
  }
  const savedAt = new Date().toISOString();
  const { error: se } = await createAdminClient().from("diagnosis_results").upsert({ // 列の権限（SQL 0044）に左右されないよう service role で書く（ベレネッツの確認は済み）
    company_id: companyId,
    summary: cut(s(formData, "summary"), 2000) || null,
    one_liner_before: strip(s(formData, "one_liner_before"), []) || null,
    seeds, brakes, fit_reasons: fit, competitor, candidate_dates: dates,
    operator_note: s(formData, "operator_note") || null,
    risk_line: cut(s(formData, "risk_line"), 400) || null,
    expires_at: expiresAt,
    created_by: user.id,
    updated_at: savedAt,
  });
  if (!se && dates.length) await supabase.from("alerts").update({ resolved_at: new Date().toISOString() }).eq("company_id", companyId).is("resolved_at", null).contains("payload", { type: "dates_declined", kind: "kickoff" });
  if (se) { return { ok: false, error: `保存できませんでした（書いた文は欄に残しています）${/summary/.test(se.message) ? "（SQL 0025 が未実行の可能性があります）" : ""}：${se.message}` }; }
  // 面談で聞いた「一言」は Q1 before としても固定（空にしたら消す）
  const { error: qe } = await supabase.from("company_profile_summary").upsert({ company_id: companyId, q1_before: strip(s(formData, "one_liner_before"), []) || null, updated_at: new Date().toISOString() });
  revalidatePath(path);
  const unused = dropped.length ? `次の入力は使われていません（欄には残しています）：${dropped.join("／")}` : "";
  // 写せないと、お客様の STEP 0 とAIの下書きの材料に、前の「一言」（または空）が残る
  if (qe) {
    console.error("saveDiagnosis.q1_before", qe.code);
    return { ok: true, base: savedAt, kept: `診断結果は保存しましたが、「一言」を、お客様の STEP 0 の説明に反映できませんでした。少し待って、もう一度保存してください。${unused ? `また、${unused}` : ""}` };
  }
  if (unused) return { ok: true, base: savedAt, kept: `保存しましたが、${unused}` };
  return { ok: true, base: savedAt };
}

const NOT_SAVED = "担当者として登録できませんでした。招待メールは送っていません。少し待って、同じボタンをもう一度押してください";

/** 担当者を招待（アカウント作成＋マジックリンク送付）して、診断結果を公開する。結果は別の画面へ送らずに返す（送ると画面が作り直され、上の「結果を書く」の書きかけが消えるため） */
export async function publishDiagnosis(formData: FormData): Promise<KeepResult> {
  const { supabase } = await requireOperator();
  const companyId = s(formData, "company_id");
  const email = s(formData, "email").toLowerCase();
  const name = stripHonorific(s(formData, "display_name")); // 「様」はアプリが付ける
  const admin = createAdminClient();
  const back = (error: string): KeepResult => ({ ok: false, error });
  const { data: co } = await supabase.from("companies").select("status").eq("id", companyId).single();
  // 公開・招待は、適合の判定が「適合」のときだけ（判定が変わったのに ◎適合 の結果を出し続けないため）
  const gate = await (await import("@/server/intake")).inviteGate(companyId, co?.status ?? "diagnosed");
  if (!gate.ok) return back(gate.reason);
  const { count: memberCount, error: ce } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("company_id", companyId);
  // 人数を読めないまま進むと、2人目以降を主担当にしてしまう
  if (ce) return back("いまの担当者を読み込めませんでした。招待メールは送っていません。少し待って、同じボタンをもう一度押してください");
  if (!email && !memberCount) return back("お客様の担当者がまだいません。担当者のメールアドレスを入れてください");
  if (email) {
    const { data: list, failed } = await listAllUsers(admin);
    // 一覧を読み切れないまま進むと、登録済みの人（別の会社の人を含む）を「新しい人」として登録し直してしまう
    if (failed) return back(NOT_SAVED);
    const existing = list?.users.find((u) => u.email?.toLowerCase() === email);
    if (existing) {
      // 既存ユーザー：運営者・他社の担当者は登録しない。役割と名前は変えない（名前は入力があるときだけ）
      const { data: prof, error: pe } = await admin.from("profiles").select("role, company_id, display_name").eq("id", existing.id).maybeSingle();
      if (pe) return back(NOT_SAVED); // 読めないまま進むと、運営者・別の会社の人かどうかを確かめずに登録してしまう
      if (prof?.role === "operator") return back("そのメールアドレスは運営者です。顧客の担当者には登録できません");
      if (prof?.company_id && prof.company_id !== companyId) return back("そのメールアドレスは別の会社の担当者として登録済みです");
      const { error: ue } = await admin.from("profiles").upsert({ id: existing.id, company_id: companyId, role: prof?.role ?? (memberCount ? "customer_member" : "customer_admin"), display_name: name || prof?.display_name || email, disabled_at: null });
      if (ue) { console.error("publishDiagnosis.profile", ue.code); return back(NOT_SAVED); }
      // 外していた人を招待し直したときは、サインインの停止も解く（担当者の追加と同じ）
      const { error: be } = await admin.auth.admin.updateUserById(existing.id, { ban_duration: "none" });
      if (be) { console.error("publishDiagnosis.unban", be.status); revalidatePath(`/admin/${companyId}/diagnosis`); return back("担当者として登録しましたが、サインインできる状態にできませんでした。招待メールは送っていません。少し待って、同じボタンをもう一度押してください"); }
      const { error: oe } = await admin.auth.signInWithOtp({ email, options: { emailRedirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`, shouldCreateUser: false } });
      if (oe) { console.error("publishDiagnosis.signInWithOtp", oe.status, (oe as { code?: string }).code); revalidatePath(`/admin/${companyId}/diagnosis`); return back("担当者として登録しましたが、サインインリンクを送れませんでした。少し時間をおいて、同じボタンをもう一度押してください"); }
    } else {
      const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback` });
      if (error || !invited?.user) return back(`招待できませんでした（${error?.message ?? "不明なエラー"}）`);
      const { error: ue } = await admin.from("profiles").upsert({ id: invited!.user!.id, company_id: companyId, role: memberCount ? "customer_member" : "customer_admin", display_name: name || email });
      // 招待メールは出たが登録が無いと、本人はリンクを押してもサインインできない
      if (ue) { console.error("publishDiagnosis.profile", ue.code); return back("招待メールは送りましたが、担当者として登録できませんでした（このままでは、本人がリンクを押しても入れません）。1〜2分おいて、同じボタンをもう一度押してください"); }
    }
  }
  const nowIso = new Date().toISOString();
  // 公開中の結果に担当者を足すだけのときは、公開日を変えない（お客様の画面の「◯月◯日 公開」が、招待のたびに今日に変わるため）
  const { data: pub, error: pubErr } = await supabase.from("diagnosis_results").update({ published_at: nowIso }).eq("company_id", companyId).is("published_at", null).select("company_id");
  const { count: already, error: alErr } = pubErr || pub?.length ? { count: 0, error: null } : await supabase.from("diagnosis_results").select("company_id", { count: "exact", head: true }).eq("company_id", companyId).not("published_at", "is", null);
  if (pubErr || alErr || (!pub?.length && !already)) {
    const msg = "結果の公開を記録できませんでした。診断結果が保存されているか確かめて、同じボタンをもう一度押してください";
    if (!email) return back(msg);
    revalidatePath(`/admin/${companyId}/diagnosis`);
    return { ok: true, warn: true, notice: `招待メールは送りましたが、${msg}（招待メールを送り直さないときは、メールアドレスは空のままで構いません）` };
  }
  // 申し込み・閲覧の期限が空か過ぎていれば、公開から1か月（日本時間のその日の23:59）を入れる。画面の「◯月◯日まで」と、申し込みの締め切りを同じ日にするため
  // 空、または過ぎている（いったん非公開にして公開し直した等）ときは入れ直す。開いた瞬間に締め切り、を防ぐ
  const { error: exErr } = await supabase.from("diagnosis_results").update({ expires_at: oneMonthLaterJst(nowIso) }).eq("company_id", companyId).or(`expires_at.is.null,expires_at.lt.${nowIso}`);
  // 期限を入れられないと、過ぎた期限のまま公開され、お客様が開いた瞬間に「締め切りました」になる（空のままなら締め切りが無い）
  if (exErr) {
    console.error("publishDiagnosis.expires", exErr.code);
    revalidatePath(`/admin/${companyId}/diagnosis`);
    revalidatePath(`/admin/${companyId}`);
    return { ok: true, warn: true, notice: `${email ? "招待メールを送り、" : ""}公開しましたが、申し込み・閲覧の期限を確かめられませんでした（期限が空か過ぎた日だと、お客様の画面の締め切りが正しく出ません）。少し待って、メールアドレスは空のまま、「公開して招待する」の欄のボタン（「招待を送る」）をもう一度押してください` };
  }
  revalidatePath(`/admin/${companyId}/diagnosis`);
  revalidatePath(`/admin/${companyId}`);
  return { ok: true, notice: already ? (email ? "招待メールを送りました（診断結果は公開中のままです）" : "診断結果は、すでに公開中です（公開日は変えていません）") : email ? "公開しました。招待メールを送りました" : "公開しました" };
}

/** 「結果を書く」から判定を決める（記録ページと同じ値。適合にすると公開・招待の欄が開く）。結果は別の画面へ送らずに返す（上の「結果を書く」の書きかけを消さないため） */
export async function setVerdict(formData: FormData): Promise<{ ok: boolean; error?: string; done?: string }> {
  const { supabase, user } = await requireOperator();
  const companyId = s(formData, "company_id");
  const verdict = s(formData, "verdict");
  if (!["fit", "unfit", "hold"].includes(verdict)) return { ok: false, error: "判定を選んでください" };
  const { error } = await supabase.from("diagnosis_intakes").upsert({ company_id: companyId, verdict, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
  if (error) return { ok: false, error: "判定を保存できませんでした：" + error.message };
  // 判定を「適合」以外にしたら、公開中の結果（◎適合・申し込みボタン）を非公開に戻す（契約前の会社だけ）
  const unpub = verdict !== "fit" ? await unpublishIfDiagnosed(supabase, companyId) : "none";
  revalidatePath(`/admin/${companyId}/diagnosis`);
  revalidatePath(`/admin/${companyId}/intake`);
  revalidatePath(`/admin/${companyId}`);
  const label = { fit: "適合", unfit: "不適合", hold: "保留" }[verdict as "fit" | "unfit" | "hold"];
  if (unpub === "failed") return { ok: false, error: `判定は「${label}」にしましたが、公開中の結果を非公開に戻せませんでした。お客様の画面に「◎適合」の結果が出たままになっていることがあります。少し待って、もう一度「判定を保存」を押してください` };
  return { ok: true, done: `判定を「${label}」にしました${verdict === "fit" ? "。「公開して招待する」の欄から、お客様を登録できます" : unpub === "done" ? "。公開していた結果は非公開に戻しました（お客様の画面に出ません）" : ""}` };
}
