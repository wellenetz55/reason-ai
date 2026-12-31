import { NextResponse } from "next/server";
import { cronAuthorized } from "@/server/cronAuth";
import { createAdminClient } from "@/lib/supabase/admin";
import { changeStatus } from "@/server/statusChange";
import { pruneSigninAttempts } from "@/server/signinThrottle";

export async function GET(request: Request) {
  const auth = request.headers.get("authorization");
  if (!cronAuthorized(auth)) return NextResponse.json({ ok: false }, { status: 401 });
  const admin = createAdminClient();
  await pruneSigninAttempts().catch(() => {}); // サインイン回数の記録は1日で消す（SQL 0051。表が無い間は何もしない）
  const now = new Date();
  const iso = now.toISOString();
  // grace -> locked（ベレネッツの操作と同じ本体を通し、アラート整理などの後処理も行う）
  const { data: graceEnd } = await admin.from("companies").select("id").eq("status", "grace").lt("grace_until", iso);
  for (const c of graceEnd ?? []) await changeStatus(admin, c.id, "locked");
  // extended -> advisor
  const { data: extEnd } = await admin.from("companies").select("id").eq("status", "extended").lt("extension_until", iso);
  // 仕様（06）：延長期限を過ぎ、かつ確認セッション③が未実施のときだけ顧問扱いへ。③を終えた会社はベレネッツが次の状態を決める
  const extIds = (extEnd ?? []).map((c) => c.id);
  const { data: s3, error: s3Err } = extIds.length ? await admin.from("company_meetings").select("company_id").in("company_id", extIds).eq("kind", "session3").not("held_at", "is", null) : { data: [], error: null };
  // ③の記録を読めないまま進むと、③を終えた会社まで「未実施」とみなして顧問扱いにしてしまう。この日は進めず、翌朝の処理に任せる
  if (s3Err) console.error("cron.daily session3", s3Err.message);
  const s3Done = new Set((s3 ?? []).map((m) => m.company_id));
  if (!s3Err) for (const c of extEnd ?? []) if (!s3Done.has(c.id)) await changeStatus(admin, c.id, "advisor", { advisor_since: iso });
  // stale7 alerts
  const { data: companies } = await admin.from("companies").select("id, status").in("status", ["onboarding", "week1_2", "week3_5", "week6_8", "extended"]);
  for (const c of companies ?? []) {
    const { data: last, error: lastErr } = await admin.from("activity_log").select("created_at").eq("company_id", c.id).not("event", "like", "%.error").not("event", "like", "intake.%").not("event", "like", "admin.%").order("created_at", { ascending: false }).limit(1).maybeSingle();
    // 操作の記録を読めなかった会社は、「7日操作なし」を出しも消しもしない（読めないだけで「止まっています」と出さない）
    if (lastErr) { console.error("cron.daily last activity", lastErr.message); continue; }
    const lastAt = last ? new Date(last.created_at) : null;
    if (!lastAt || now.getTime() - lastAt.getTime() > 7 * 86400000) {
      const { data: existing, error: exErr } = await admin.from("alerts").select("id").eq("company_id", c.id).eq("kind", "stale7").is("resolved_at", null).limit(1).maybeSingle();
      if (exErr) { console.error("cron.daily stale7", exErr.message); continue; } // もう出ているかを確かめられないときは、重ねて出さない
      if (!existing) await admin.from("alerts").insert({ company_id: c.id, kind: "stale7", payload: { last_at: lastAt?.toISOString() ?? null } });
    } else {
      // 操作が再開していれば「7日操作なし」は済みにする
      await admin.from("alerts").update({ resolved_at: iso }).eq("company_id", c.id).eq("kind", "stale7").is("resolved_at", null);
    }
  }
  // 手動バックアップのダウンロード用の一時ファイル（全社のデータを含む）は、1時間を過ぎたら消す
  const { data: dl } = await admin.storage.from("backups").list("downloads", { limit: 100 });
  const stale = (dl ?? []).filter((o) => o.id && new Date(o.created_at ?? 0).getTime() < now.getTime() - 3600_000);
  if (stale.length) await admin.storage.from("backups").remove(stale.map((o) => `downloads/${o.name}`));
  return NextResponse.json({ ok: true, at: iso });
}
