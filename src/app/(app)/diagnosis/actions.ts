"use server";
import { redirect } from "next/navigation";
import { inviteGate } from "@/server/intake";
import { revalidatePath } from "next/cache";
import { requireCustomer, isMember } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyOperators, notifyCustomer } from "@/server/notify";
import { fmtMeeting } from "@/lib/meetings";

/** 顧客が「申し込む」を押す → 申込日時を記録し、ベレネッツに知らせる（契約書・請求書はアプリ外で送る）。受け付けたら ok を返し、画面側（ApplyForm）がホームを開き直す */
export async function applyProgram(): Promise<{ ok: boolean; error?: string }> {
  const { company, user, profile, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  if (isMember(profile)) { revalidatePath("/diagnosis"); return { ok: false, error: "お申し込みは、御社の担当者（主担当）が行います。" }; } // 申し込みは担当者だけ（開いたままの画面から押したとき）
  const admin = createAdminClient();
  // 契約前で、結果が公開されていて、閲覧期限内のときだけ受け付ける
  if (company.status !== "diagnosed") { revalidatePath("/diagnosis"); return { ok: false }; }
  const { data: dr, error: drErr } = await admin.from("diagnosis_results").select("published_at, expires_at").eq("company_id", company.id).maybeSingle();
  // 読めなかったとき：締め切り・非公開とは限らないので、黙って戻さず、申込の欄で知らせる（もう一度押せる）
  if (drErr) { revalidatePath("/diagnosis"); redirect("/diagnosis?apply=failed#apply-now"); }
  if (!dr?.published_at || (dr.expires_at && new Date(dr.expires_at) < new Date())) { revalidatePath("/diagnosis"); return { ok: false }; }
  // 判定が「適合」のときだけ受け付ける（公開後に判定を変えた場合の取りこぼしを止める）
  // ボタンは出たままになるので、黙って戻さず、受け付けられなかったことを申込の欄で知らせる
  if (!(await inviteGate(company.id, company.status)).ok) { revalidatePath("/diagnosis"); redirect("/diagnosis?apply=failed#apply-now"); }
  // 二度押しでも1回だけ：まだ申込が入っていない行だけを更新し、更新できたときだけ知らせる
  const { data: won, error: applyErr } = await admin.from("companies").update({ applied_at: new Date().toISOString() }).eq("id", company.id).is("applied_at", null).select("id");
  // 保存に失敗したときは、申込の欄を残したままにする（もう一度押せる）。押しても何も起きなかったように見えないよう、欄に知らせを出す
  if (applyErr) { revalidatePath("/diagnosis"); redirect("/diagnosis?apply=failed#apply-now"); }
  if (!won?.length) {
    // すでに申込済み（二度押し）：受付の表示があるホームへ（画面側で開く）
    revalidatePath("/diagnosis");
    revalidatePath("/");
    return { ok: true };
  }
  await admin.from("alerts").insert({ company_id: company.id, kind: "escalation", payload: { type: "program_applied", by: user.id } });
  // 押した本人に受付メール
  if (user.email) {
    await notifyCustomer({
      to: user.email,
      subject: "お申し込みを受け付けました",
      lines: [
        `${company.name}`,
        `${profile.display_name && profile.display_name !== user.email ? `${profile.display_name} 様` : "ご担当者様"}`,
        "",
        "お申し込みを受け付けました。",
        "2営業日以内に申込書・契約書と請求書をお送りします。",
        "この時点で費用は発生していませんのでご安心ください。",
        "",
        "株式会社ベレネッツ",
      ],
      path: "/diagnosis",
    });
  }
  await notifyOperators({ subject: `${company.name} から申込がありました`, lines: [`${company.name} の担当者が、診断結果ページで「このプログラムに申し込む」を押しました。`, "申込書・契約書と請求書をメールでお送りください。契約・入金を確認したら、管理画面で「契約済」「入金済」を記録してください。"], path: `/admin/${company.id}` });
  revalidatePath("/diagnosis");
  revalidatePath("/");
  // 申込後の結果ページは申込の欄が消えるだけになるので、画面側で「お申し込みを受け付けました」と進み具合が出るホームを開く
  return { ok: true };
}

const NOT_NOW = "いまはキックオフの日程を選べません。画面を読み込み直しても変わらない場合は、「ベレネッツに質問を残す」からお知らせください。";

/** 顧客がキックオフ候補日を選ぶ（契約・入金の確認後のみ） → 面談として登録し、ベレネッツに知らせる */
export async function chooseKickoff(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const { company, user, profile, viewing } = await requireCustomer();
  if (viewing) redirect("/"); // ベレネッツの閲覧モードでは書き込まない
  // 選べなかったとき：画面を描き直し（送信中の表示を残さず、いまの候補を出す）、理由を返す
  const failed = (error: string) => { revalidatePath("/", "layout"); return { ok: false, error }; };
  if (isMember(profile)) return failed("キックオフの日程は、御社の担当者（主担当）が選びます。"); // キックオフの日程を選ぶのは担当者だけ
  const iso = String(formData.get("date") || "");
  // キックオフ日を選ぶのは、キックオフ前の会社（diagnosed／入金後にベレネッツが「キックオフ前」に進めた onboarding）
  if (company.status !== "diagnosed" && company.status !== "onboarding") return failed(NOT_NOW);
  const admin = createAdminClient();
  const { data: c } = await admin.from("companies").select("paid_at").eq("id", company.id).single();
  if (!c?.paid_at) return failed(NOT_NOW);
  // 候補は、結果ページの候補日と、面談に登録した未実施のキックオフの両方（過ぎた日は選べない）
  const { loadKickoff } = await import("@/server/kickoff");
  const k = await loadKickoff(company.id);
  // 面談に入っているキックオフは、日を記録する前に読む（記録したあとで読めないと、同じ日の面談を二重に作り、選ばれなかった候補も残るため）
  const { data: kms, error: kmsErr } = await admin.from("company_meetings").select("id, scheduled_at").eq("company_id", company.id).eq("kind", "kickoff").is("held_at", null);
  const NOT_READ = "日程を読み込めなかったため、今回は何も変えていません。少し待って、もう一度お試しください。";
  if (k.failed) return failed(NOT_READ);
  if (k.chosen || !k.candidates.includes(iso) || new Date(iso) <= new Date()) {
    // 二度押しで、同じ日がもう決まっているときは、できたとみなす
    if (k.chosen && new Date(k.chosen).getTime() === new Date(iso).getTime()) { revalidatePath("/", "layout"); return { ok: true }; }
    return failed("選んだ候補日は、日時が過ぎたか、日程が先に決まった・変わったため、選べませんでした。いま出ている日程をご確認ください。");
  }
  if (kmsErr) return failed(NOT_READ);
  // 二度押しでも1回だけ：まだ選ばれていないときだけ書き込み、書き込めた側だけが先へ進む
  const chosenAt = new Date().toISOString();
  const { data: won } = await admin.from("diagnosis_results").update({ chosen_date: iso, chosen_at: chosenAt }).eq("company_id", company.id).is("chosen_date", null).select("company_id");
  if (!won?.length) {
    // 結果の行がまだ無い（候補が面談にだけある）ときは作る。同時に2回来ても、会社ごとに1行なので片方は失敗して止まる
    const { error } = await admin.from("diagnosis_results").insert({ company_id: company.id, chosen_date: iso, chosen_at: chosenAt });
    if (error) return failed("保存できなかったか、先に日程が決まっていました。いま出ている日程をご確認ください。候補が残っているときは、少し待って、もう一度お選びください。");
  }
  // 面談のキックオフ：選んだ日時のものがあればそれを残し（会議URLは残る）、ほかの未実施の候補は外す。無ければ1件作る
  const same = (kms ?? []).find((m) => new Date(m.scheduled_at as string).getTime() === new Date(iso).getTime());
  const others = (kms ?? []).filter((m) => m.id !== same?.id && new Date(m.scheduled_at as string).getTime() > Date.now());
  if (same) {
    if (others.length) await admin.from("company_meetings").delete().in("id", others.map((m) => m.id));
  } else {
    const first = (kms ?? [])[0];
    if (first) {
      await admin.from("company_meetings").update({ scheduled_at: iso }).eq("id", first.id);
      const rest = (kms ?? []).slice(1).filter((m) => new Date(m.scheduled_at as string).getTime() > Date.now());
      if (rest.length) await admin.from("company_meetings").delete().in("id", rest.map((m) => m.id));
    } else {
      await admin.from("company_meetings").insert({ company_id: company.id, kind: "kickoff", scheduled_at: iso, created_by: user.id });
    }
  }
  await admin.from("alerts").insert({ company_id: company.id, kind: "escalation", payload: { type: "kickoff_chosen", date: iso, by: user.id } });
  await notifyOperators({ subject: `${company.name} がキックオフ日を選びました（${fmtMeeting(iso)}）`, lines: [`${company.name} の担当者が、キックオフの日程を ${fmtMeeting(iso)} に決めました。`, "面談に会議URLを入れ、状態を「キックオフ前」に変えると STEP 0 が開きます。"], path: `/admin/${company.id}` });
  revalidatePath("/diagnosis");
  revalidatePath("/");
  // プログラム開始後のホームで選んだときは候補の枠が消えるだけになるので、決まった印を付けてホームへ戻す
  if (formData.get("from") === "home") redirect("/?meeting=chosen&kind=kickoff");
  return { ok: true };
}

/** 顧客が診断結果ページを開いた記録。開くたびにベレネッツに通知する（10分以内の連続表示は1回と数える） */
export async function recordDiagnosisView() {
  const { company, user, profile, viewing } = await requireCustomer();
  if (viewing) return; // ベレネッツの閲覧は数えない
  const admin = createAdminClient();
  // 契約後に開いたときは、閲覧の記録・通知をしない（申込前の検討状況を知るための記録のため）
  // 申込後（振り返りで開く）も記録・通知しない
  if (company.status !== "diagnosed" || company.applied_at) return;
  const { data: d } = await admin.from("diagnosis_results").select("first_viewed_at, last_viewed_at, view_count, published_at").eq("company_id", company.id).maybeSingle();
  if (!d || !d.published_at) return;
  const now = new Date();
  const last = d.last_viewed_at ? new Date(d.last_viewed_at) : null;
  if (last && now.getTime() - last.getTime() < 10 * 60 * 1000) {
    await admin.from("diagnosis_results").update({ last_viewed_at: now.toISOString() }).eq("company_id", company.id);
    return;
  }
  const count = (d.view_count ?? 0) + 1;
  await admin.from("diagnosis_results").update({ first_viewed_at: d.first_viewed_at ?? now.toISOString(), last_viewed_at: now.toISOString(), view_count: count }).eq("company_id", company.id);
  if (!d.first_viewed_at && company.status === "diagnosed") await admin.from("alerts").insert({ company_id: company.id, kind: "escalation", payload: { type: "diagnosis_viewed", by: user.id } });
  const who = profile.display_name ?? "担当者";
  await notifyOperators({
    subject: count === 1 ? `${company.name} が適合診断の結果を開きました` : `${company.name} が適合診断の結果を再び開きました（${count}回目）`,
    lines: [
      count === 1 ? `${company.name} の ${who} さんが、適合診断の結果ページを初めて開きました。` : `${company.name} の ${who} さんが、適合診断の結果ページをもう一度開きました（${count}回目${d.first_viewed_at ? `、初回は ${fmtMeeting(d.first_viewed_at)}` : ""}）。`,
      count >= 3 ? "何度も読み返しています。迷っている点があるかもしれません。ひと声かける頃合いです。" : "申込ボタンが押されると、別途お知らせします。",
    ],
    path: `/admin/${company.id}`,
  });
}
