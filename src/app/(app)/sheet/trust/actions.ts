"use server";
import { SEAL_NEEDS_REASON, SEAL_ADMIN_ONLY, sealCheck, isSealed } from "@/server/seals";
import { isMember } from "@/lib/session";
import { MAX, cut, nl } from "@/lib/limits";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { draftBecause } from "@/server/because";
import { loadProfileContext } from "@/server/profile";
import { aiGuard, noteReadFailure } from "@/server/aiGuard";
import { BECAUSE_TYPES } from "@/lib/because";
import { markOf, movedUnder, unseen } from "@/lib/editBase";

/** 根拠の種類は、決まった3つのどれかだけを保存する（それ以外の文字は入れない） */
const axisOf = (v: unknown): string | null => BECAUSE_TYPES.find((t) => t.key === v)?.key ?? null;

/** なぜならが空の行（最大10）に AI の下書きを付ける */
export async function requestBecauseDrafts() {
  const { supabase, company, user } = await requireStage("trust");
  // 材料は他のステップと同じ（御社の説明の下書き・資料・適合診断・面談記録も含む）。承認済みの項目だけだと、資料はあるのに根拠が拾えない
  const [profile, { data: rows, error: rowsErr }] = await Promise.all([
    loadProfileContext(supabase, company.id),
    supabase.from("sheet_rows").select("id, value_raw, experience_value, experience_value_v1").eq("company_id", company.id).eq("status", "active").or("because_phrase.is.null,because_phrase.eq.").order("seq").limit(10),
  ]);
  // 御社の内容（説明・資料・組）を読めなかったときは、AIに頼まずに知らせる
  if (!profile || rowsErr) {
    console.error("because.draft read", rowsErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "because.draft");
    revalidatePath("/sheet/trust");
    return;
  }
  const targets = (rows ?? []).filter((r) => r.value_raw).map((r) => ({ id: r.id, value: r.value_raw as string, experience: r.experience_value ?? r.experience_value_v1 }));
  // 「なぜなら」が空の組が無ければAIを呼ばない（呼び出し回数の上限を無駄に使わない）
  if (!targets.length) { revalidatePath("/sheet/trust"); return; }
  const drafts = await aiGuard(supabase, company.id, user.id, "because.draft", () => draftBecause({ companyName: company.name, profile, rows: targets }));
  if (!drafts) { revalidatePath("/sheet/trust"); return; }
  const TAGS = ["fact", "verify", "hypothesis"];
  // 待つ間に体験価値が別の画面で直された組には入れない（直す前の体験価値を見て書いた「なぜなら」なので）。空だった体験価値が書かれただけなら入れる
  const { data: nowRows, error: nowErr } = await supabase.from("sheet_rows").select("id, experience_value, experience_value_v1, because_phrase").eq("company_id", company.id).in("id", targets.map((t) => t.id));
  if (nowErr) console.error("because.draft reread", nowErr.code); // 読み直せなかったときは、これまでどおり入れる（提供価値と「なぜなら」が空かは、下の保存の条件で確かめる）
  const nowBy = new Map((nowRows ?? []).map((r) => [r.id as string, r]));
  // 実際に下書きが入った行だけを数える（AIが1組も返さない・保存できないときに、押しても何も起きなかったように見えないように）
  let tried = 0, saved = 0, failed = 0;
  const ok = new Set<string>(); // 保存の失敗なしに終わった組（待つ間に御社が書いた分を含む）
  for (const d of drafts) {
    const t = targets.find((x) => x.id === d.id);
    if (!t || typeof d.because !== "string" || !d.because.trim()) continue;
    tried++;
    const cur = nowBy.get(t.id);
    if (cur && t.experience?.trim() && nl(cur.experience_value ?? cur.experience_value_v1) !== nl(t.experience)) {
      if (cur.because_phrase?.trim()) ok.add(d.id); // 御社が「なぜなら」も書いていたなら済み。まだ空なら「下書きが入らなかった」に数えて知らせる
      continue;
    }
    const patch: Record<string, unknown> = { because_phrase: cut(d.because.trim(), MAX.value), because_tag: TAGS.includes(String(d.tag)) ? d.tag : "hypothesis", because_only_us: !!d.only_us, because_by: "ai", trust_axis: axisOf(d.type) };
    // AIを待つ間にお客様が「なぜなら」を書いていたら上書きしない（空のままの行だけに入れる）
    // 入った数は select ではなく count で見る。「空なら」の条件（or）と select を一緒に使うと、DB の窓口（PostgREST）が 400 を返すか、保存できても 0件と返す
    const { count: upd, error: updErr } = await supabase.from("sheet_rows").update(patch, { count: "exact" }).eq("id", d.id).eq("company_id", company.id)
      .eq("value_raw", t.value) // 待つ間に提供価値が直された組には入れない（直す前の文への「なぜなら」なので）
      .or("because_phrase.is.null,because_phrase.eq.");
    if (updErr) { failed++; continue; }
    if (!upd) {
      // 入らなかった理由を分ける：御社が書いていたなら済み。まだ空なら（文が直された）「下書きが入らなかった」に数えて知らせる
      const { data: now } = await supabase.from("sheet_rows").select("because_phrase").eq("id", d.id).eq("company_id", company.id).maybeSingle();
      if (!now || now.because_phrase?.trim()) ok.add(d.id);
      continue;
    }
    ok.add(d.id);
    saved++;
    // お客様の体験価値は上書きしない（空のときだけAIの下書きを入れる）。AIを待つ間に、体験価値だけを書いていることもあるので（STEP 1・STEP 5 の「直す」）、
    // 「なぜなら」とは分けて、いまも両方の欄が空の行だけに入れる
    if (typeof d.experience === "string" && d.experience.trim() && !t.experience) {
      const { error: expErr } = await supabase.from("sheet_rows").update({ experience_value: cut(d.experience.trim(), MAX.value) }).eq("id", d.id).eq("company_id", company.id)
        .or("experience_value.is.null,experience_value.eq.").or("experience_value_v1.is.null,experience_value_v1.eq.");
      if (expErr) console.error("because.draft experience", expErr.code);
    }
  }
  // 1行も入らなかったとき：AIが使える下書きを返さなかった（empty）か、保存に失敗した（save）なら、画面で知らせる。
  // AIを待つ間に御社がその行を書いていただけのときは、知らせは出さない（一覧にはもう文が入っている）
  if (saved === 0 && (tried === 0 || failed > 0)) {
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "because.draft.error", payload: { msg: tried === 0 ? "empty" : "save" } });
    revalidatePath("/sheet/trust");
    return;
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "because.draft", payload: { n: saved, asked: targets.length, left: targets.length - ok.size } });
  revalidatePath("/sheet/trust");
}

/** now：「直す」を開いているあいだに文が変わっていて保存しなかったとき、いま保存されている内容 */
/** moved：組が別の画面で保留・却下になり、編集欄ごと一覧から消えるとき */
type Result = { ok: boolean; error?: string; moved?: boolean; now?: { experience: string; because: string; tag: string; type: string; only: boolean } };
const TAG_LABEL: Record<string, string> = { fact: "事実", verify: "要確認", hypothesis: "仮説" };
/** 読み書きに失敗したとき：「見つかりません」と言わない。画面は描き直さない（描き直しでも読めないと、書きかけの欄ごと消えるため） */
const NOT_SAVED: Result = { ok: false, error: "保存できませんでした。少し待って、もう一度お試しください。" };

/** 三連を直す／承認する。直す画面からは結果を受け取り、保存できなかったときは編集欄を閉じずに知らせる */
export async function saveTripleWithResult(formData: FormData): Promise<Result> { return doSaveTriple(formData); }

async function doSaveTriple(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("trust");
  const rowId = String(formData.get("row_id"));
  const action = String(formData.get("action")); // fix | approve
  if (isMember(profile) && action !== "fix") { revalidatePath("/sheet/trust"); return { ok: false, error: "承認は担当者が行います。" }; } // 承認は担当者だけ
  const { data: row, error: readErr } = await supabase.from("sheet_rows").select("id, value_raw, experience_value, experience_value_v1, because_phrase, because_tag, because_by, because_only_us, trust_axis, status, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  if (readErr) { console.error("because.save read", readErr.code); return NOT_SAVED; }
  if (!row) { revalidatePath("/sheet/trust"); return { ok: false, error: "この組が見つかりませんでした。画面を読み込み直してください。" }; }
  // 組が別の画面で保留・却下になっていたら、変えずに知らせる（変えても一覧に出ず、できたのか分からないまま消えるため）
  if (row.status !== "active") { revalidatePath("/sheet/trust"); return { ok: false, moved: true, error: `この組は、別の画面で先に保留か却下になっていたため、${action === "fix" ? "保存" : "承認"}していません。組は、STEP 1 の一覧に残っています。` }; }
  const member = isMember(profile);
  // 見直しの記録は、保存できたあとに書く（保存に失敗したのに「直した」という記録だけが残らないように）
  let review: { action: string; after: string | null };
  let expReview: { before: string; after: string } | null = null; // 体験価値を書き直したとき（「なぜなら」だけの記録だと、体験価値の直しが管理画面の「修正」で文字数0に見える）
  let recordSeal: (() => Promise<void>) | null = null; // 封の変更の記録も、保存できたあとに書く
  // メンバーの修正は承認待ち（because_by を "ai" のままにして「承認」ボタンを残す）。印を「事実」にするのは担当者だけ
  const patch: Record<string, unknown> = { because_by: member ? "ai" : "customer" };
  if (action === "fix") {
    const exp = cut(String(formData.get("experience") || "").trim(), MAX.value);
    const because = cut(String(formData.get("because") || "").trim(), MAX.value);
    const tag = String(formData.get("tag") || "hypothesis");
    // 「直す」を開いているあいだに文が変わっていたら、開いた時点の文で上書きしない（待つ間に付いたAIの「なぜなら」や、別の人の直しが、知らせなしに消えるため）
    const expNow = row.experience_value ?? row.experience_value_v1 ?? ""; // 編集欄の初めの値と同じ見方
    const markNow = markOf(row.because_tag, row.trust_axis, row.because_only_us);
    const markMoved = formData.has("base_mark") && String(formData.get("base_mark")) !== markNow && markOf(tag, String(formData.get("type") ?? ""), formData.get("only_us") === "1") !== markNow;
    if (movedUnder(formData.get("base_experience"), expNow, exp) || movedUnder(formData.get("base_because"), row.because_phrase, because) || markMoved) {
      revalidatePath("/sheet/trust");
      return {
        ok: false, now: { experience: expNow, because: row.because_phrase ?? "", tag: row.because_tag ?? "hypothesis", type: row.trust_axis ?? "", only: !!row.because_only_us },
        error: `編集欄を開いているあいだに、この組の文か根拠の印が変わっていたため（AIの下書きが付いた、または別の画面で直された）、まだ保存していません。\nいま保存されている内容：お客様は「${expNow || "（空）"}」　なぜなら「${row.because_phrase || "（空）"}」${row.because_phrase ? `（${TAG_LABEL[row.because_tag ?? "hypothesis"] ?? "仮説"}）` : ""}\n御社が書き換えた欄はそのまま残し、書き換えていない欄だけ、この内容に入れ替えました。もう一度押すと、上の欄の内容で保存します。`,
      };
    }
    const sealTagNow = row.because_by === "ai" ? "hypothesis" : row.because_tag ?? "hypothesis"; // 承認前のAIの下書きは仮封
    // 「なぜなら」に付く、根拠の種類と「当社しかありません」を変えたか（文や印と同じく、メンバーが変えたら承認待ちに戻す）
    const sideChanged = axisOf(formData.get("type")) !== axisOf(row.trust_axis) || (formData.get("only_us") === "1") !== !!row.because_only_us;
    // メンバーの修正は承認待ち（AIの下書き扱い）に戻るため、封をした言葉を変えると記録なしで封が外れてしまう。封をした言葉はメンバーには変えさせない
    if (member) {
      const tagAfter = tag === "fact" ? "verify" : ["fact", "verify", "hypothesis"].includes(tag) ? tag : "hypothesis";
      // 体験価値（STEP 5）がまだ空なら、STEP 1 の文を下地に出しているだけなので「変えた」とは見ない（封の確認と同じ）
      const expChanged = nl(row.experience_value).trim() !== "" && nl(exp) !== nl(row.experience_value);
      const becChanged = nl(because) !== nl(row.because_phrase) || (tagAfter !== (row.because_tag ?? "hypothesis") && tag !== (row.because_tag ?? "hypothesis")) || sideChanged;
      if ((expChanged && (await isSealed(supabase, company.id, "sheet_rows.experience_value", row.created_at))) || (becChanged && (await isSealed(supabase, company.id, "sheet_rows.because_phrase", row.created_at, sealTagNow)))) { revalidatePath("/sheet/trust"); return { ok: false, error: SEAL_ADMIN_ONLY }; }
    }
    // 封（確認セッション②）：磨いた体験価値と、根拠が「事実」のなぜなら は、変えるときに理由が要る
    const seal = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [
      { column: "sheet_rows.experience_value", rowId, createdAt: row.created_at, before: row.experience_value, after: exp },
      { column: "sheet_rows.because_phrase", rowId, createdAt: row.created_at, before: row.because_phrase, after: because, tag: row.because_by === "ai" ? "hypothesis" : row.because_tag ?? "hypothesis" } /* 承認前のAIの下書きは仮封 */,
      { column: "sheet_rows.because_tag", rowId, createdAt: row.created_at, before: row.because_tag, after: ["fact", "verify", "hypothesis"].includes(tag) ? tag : "hypothesis", tag: row.because_by === "ai" ? "hypothesis" : row.because_tag ?? "hypothesis" } /* 承認前のAIの下書きは仮封 */,
    ] });
    if (!seal.ok) { revalidatePath("/sheet/trust"); return { ok: false, error: SEAL_NEEDS_REASON }; }
    recordSeal = seal.record;
    patch.experience_value = exp || null;
    patch.because_phrase = because || null;
    patch.because_tag = member && tag === "fact" ? "verify" : ["fact", "verify", "hypothesis"].includes(tag) ? tag : "hypothesis";
    // メンバーが、なぜならの文も印も変えていないときは、「事実」の印をそのまま残す。種類と「当社しかありません」も変えていない（体験価値だけを直した）ときは、承認もそのまま残す
    if (member && nl(because) === nl(row.because_phrase) && tag === (row.because_tag ?? "hypothesis")) {
      patch.because_tag = row.because_tag;
      if (!sideChanged) patch.because_by = row.because_by;
    }
    patch.because_only_us = formData.get("only_us") === "1";
    patch.trust_axis = axisOf(formData.get("type"));
    review = { action: "fix", after: because };
    // 空で保存すると STEP 1・2 の文が使われる（画面もExcelも）ので、実際に出る文どうしで比べて残す（何も変わらないのに「全部消した」と残さない）
    const expShown = exp || cut(nl(row.experience_value_v1).trim(), MAX.value);
    if (nl(expNow).trim() !== expShown) expReview = { before: expNow, after: expShown };
  } else {
    // 画面で見ていた「なぜなら」と、いまの文が違う（別の画面でメンバーが直した等）ときは承認しない
    if (nl(String(formData.get("shown") ?? "")) !== nl(row.because_phrase)) { revalidatePath("/sheet/trust"); return { ok: false, error: "この「なぜなら」は、別の画面で先に直されていたため、承認していません。いま出ている文を確かめてから、もう一度「承認」を押してください。" }; }
    // 「なぜなら」が同じでも、組の文・体験価値・根拠の印や種類が変わっていれば承認しない（見ていない内容を承認したことになるため）
    if (unseen(formData.get("shown_value"), row.value_raw) || unseen(formData.get("shown_experience"), row.experience_value ?? row.experience_value_v1) || unseen(formData.get("shown_mark"), markOf(row.because_tag, row.trust_axis, row.because_only_us))) { revalidatePath("/sheet/trust"); return { ok: false, error: "この組の文か根拠の印が、別の画面で先に変わっていたため、承認していません。いま出ている内容を確かめて、まだ承認していないときは、もう一度「承認」を押してください。" }; }
    if (!row.experience_value) patch.experience_value = row.experience_value_v1;
    review = { action: "approve", after: row.because_phrase };
  }
  // 保存できなかったとき（失敗、または1行も変わらなかった）は、できたことにしない。「直す」の編集欄は閉じず、書いた文を残す
  const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update(patch).eq("id", rowId).select("id");
  if (saveErr || !saved?.length) return NOT_SAVED;
  if (recordSeal) await recordSeal();
  // 体験価値だけを書き直したときは、「なぜなら」の側の記録（同じ文のまま）は残さない
  if (!expReview || nl(row.because_phrase).trim() !== review.after) await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "because_phrase", action: review.action, before_text: row.because_phrase, after_text: review.after, reviewer_id: user.id });
  if (expReview) await supabase.from("sheet_row_reviews").insert({ row_id: rowId, column_key: "experience_value", action: "fix", before_text: expReview.before, after_text: expReview.after, reviewer_id: user.id });
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "because.save" });
  revalidatePath("/sheet/trust");
  return { ok: true };
}
