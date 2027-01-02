"use server";
import { SEAL_NEEDS_REASON, SEAL_ADMIN_ONLY, sealCheck, isSealed } from "@/server/seals";
import { sealTag } from "@/lib/seals";
import { isMember } from "@/lib/session";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { draftCounters, type CounterIn } from "@/server/counter";
import { loadProfileContext } from "@/server/profile";
import { aiGuard, lastAiError, noteReadFailure } from "@/server/aiGuard";
import { MAX, cut, nl } from "@/lib/limits";
import { decodeCounter, encodeCounter } from "@/lib/history";
import { EVIDENCE_TAG_LABEL } from "@/lib/brakes";
import { hasHole } from "@/lib/counter";
import { NO_CHANGE, movedUnder, unseen } from "@/lib/editBase";

type Result = { ok: boolean; error?: string; /** できたことの文（画面の下に出す） */ done?: string; /** その答えが一覧から消えている（知らせは画面の下に出す） */ gone?: boolean; /** 「直す」を開いているあいだに変わっていて保存しなかったとき、いま保存されている内容 */ now?: { words: string; counter: string; because: string; tag: string } };
const SAVE_FAILED = "保存できませんでした。少し待って、もう一度お試しください。";
const NOT_READ = "御社の内容を読み込めなかったため、AIに頼んでいません。いまの答えはそのままです。少し待って、もう一度お試しください。";
const TAGS = ["fact", "verify", "hypothesis"];
/** 封の判定に使う印：承認前のAIの答えは仮封（封の対象にしない） */
const COUNTER_BATCH = 8; // 1回のAI呼び出しで扱うブレーキの枚数

type BrakeRow = { id: string; row_id: string; kind: string; customer_words: string | null; counter_message: string | null; because?: string | null; because_tag?: string | null; counter_by?: string | null; counter_approved_at?: string | null; counter_history: string[] | null; sheet_rows: { value_raw: string | null; experience_value: string | null; experience_value_v1: string | null; status: string } };

/** 読めなかったときは null（「対象のブレーキが無い」と取り違えない） */
async function loadOpenBrakes(supabase: Awaited<ReturnType<typeof requireStage>>["supabase"], companyId: string) {
  const { data, error } = await supabase
    .from("brakes")
    .select("id, row_id, kind, customer_words, counter_message, because, because_tag, counter_by, counter_approved_at, counter_history, created_at, sheet_rows!inner(company_id, status, seq, value_raw, experience_value, experience_value_v1)")
    .eq("sheet_rows.company_id", companyId)
    .eq("sheet_rows.status", "active")
    .eq("status", "active")
    .order("created_at");
  if (error) { console.error("counter.brakes read", error.code); return null; }
  return (data ?? []) as unknown as (BrakeRow & { created_at: string })[];
}

/** AIに渡した組の文（提供価値・体験価値）が、頼んだあとで直されたか */
const pairMoved = (a: BrakeRow, b: BrakeRow) => nl(a.sheet_rows.value_raw) !== nl(b.sheet_rows.value_raw) || nl(a.sheet_rows.experience_value ?? a.sheet_rows.experience_value_v1) !== nl(b.sheet_rows.experience_value ?? b.sheet_rows.experience_value_v1);

const toIn = (b: BrakeRow): CounterIn => ({
  id: b.id, kind: b.kind, words: b.customer_words ?? "", value: b.sheet_rows.value_raw ?? "",
  experience: b.sheet_rows.experience_value ?? b.sheet_rows.experience_value_v1, avoid: (b.counter_history ?? []).slice(-5).map((h) => decodeCounter(h).c),
});

/** ⑤が空のブレーキ（COUNTER_BATCH 枚ずつ）に、AIの下書きを付ける */
export async function requestCounterDrafts() {
  const { supabase, company, user } = await requireStage("counter");
  const [all, profile, { data: past }] = await Promise.all([
    loadOpenBrakes(supabase, company.id),
    loadProfileContext(supabase, company.id),
    supabase.from("activity_log").select("payload").eq("company_id", company.id).in("event", ["counter.draft", "counter.draft.error"]).order("created_at", { ascending: false }).limit(20),
  ]);
  // 御社の内容（説明・資料・ブレーキ）を読めなかったときは、AIに頼まずに知らせる
  if (!all || !profile) {
    await noteReadFailure(supabase, company.id, user.id, "counter.draft");
    revalidatePath("/sheet/counter");
    return;
  }
  // 前にAIへ頼んで返らなかったブレーキは後回し
  const skipped = new Set((past ?? []).flatMap((l) => ((l.payload as { skipped?: string[] } | null)?.skipped ?? [])));
  const pending = all.filter((b) => b.customer_words && !b.counter_message?.trim());
  const targets = [...pending.filter((b) => !skipped.has(b.id)), ...pending.filter((b) => skipped.has(b.id))].slice(0, COUNTER_BATCH);
  if (!targets.length) { revalidatePath("/sheet/counter"); return; }
  const drafts = await aiGuard(supabase, company.id, user.id, "counter.draft", () => draftCounters({ companyName: company.name, profile, items: targets.map(toIn) }));
  if (!drafts) { revalidatePath("/sheet/counter"); return; }
  const ids = new Set(targets.map((t) => t.id));
  // 待つ間に組の提供価値・体験価値が直されたブレーキにも入れない（直す前の文を前提にした答えなので）。読み直せなかったときは、これまでどおり入れる
  const reread = await loadOpenBrakes(supabase, company.id);
  const nowById = new Map((reread ?? []).map((b) => [b.id, b]));
  const gone = new Set(reread ? targets.filter((t) => !nowById.has(t.id)).map((t) => t.id) : []); // 待つ間に外されたブレーキと、保留・却下にされた組のブレーキ（一覧に出ないので、入れずに、入った数にも入らなかった数にも数えない）
  let n = 0, tried = 0, failed = 0;
  const ok = new Set<string>(gone); // 保存の失敗なしに終わったもの（待つ間に御社が書いた分・外された分を含む）
  for (const d of drafts) {
    if (!ids.has(d.id) || gone.has(d.id)) continue;
    tried++;
    const sent = targets.find((t) => t.id === d.id)!;
    const now0 = nowById.get(d.id);
    const stale = !!now0 && pairMoved(now0, sent);
    // AIを待つ間にお客様が書いた答えは上書きしない（空のままのものだけに入れる）
    // 入った数は select ではなく count で見る。「空なら」の条件（or）と select を一緒に使うと、DB の窓口（PostgREST）が 400 を返すか、保存できても 0件と返す
    const { count: upd, error: updErr } = stale ? { count: 0, error: null } : await supabase.from("brakes")
      .update({ counter_message: d.counter, because: d.because || null, because_tag: d.tag, counter_by: "ai", counter_approved_at: null }, { count: "exact" })
      .eq("id", d.id).eq("customer_words", sent.customer_words as string) // 待つ間にブレーキの言葉が直されたものには入れない（直す前の言葉への答えなので）
      .or("counter_message.is.null,counter_message.eq.");
    if (updErr) { console.error("counter.draft save", updErr.code); failed++; }
    else if (upd) { ok.add(d.id); n++; }
    else {
      // 入らなかった理由を分ける：御社が答えを書いていたなら済み。まだ空なら（言葉が直された）「下書きが入らなかった」に数えて知らせる
      const { data: now } = await supabase.from("brakes").select("counter_message").eq("id", d.id).maybeSingle();
      if (!now || now.counter_message?.trim()) ok.add(d.id);
    }
  }
  const got = new Set(drafts.map((d) => d.id));
  const skippedNow = targets.map((t) => t.id).filter((id) => !got.has(id) && !gone.has(id));
  // 1件も入らなかったとき：AIが答えを返さなかった（empty）か、保存に失敗した（save）なら、画面で知らせる。
  // AIを待つ間に御社がその答えを書いていただけのときは、失敗と出さない（一覧にはもう答えが入っている）
  const allGone = gone.size === targets.length; // 黙って終わらせない
  const bad = n === 0 && (tried === 0 || failed > 0);
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: bad ? "counter.draft.error" : "counter.draft", payload: bad ? { msg: allGone ? "gone" : tried === 0 ? "empty" : "save", skipped: skippedNow } : { n, asked: targets.length, left: targets.length - ok.size, skipped: skippedNow } });
  revalidatePath("/sheet/counter");
}

/** 1枚だけ、AIに別の答えを出してもらう（前の案と同じにならないように伝える）。できなかったときは理由を返す（画面がその答えの下に知らせる） */
export async function redraftCounter(formData: FormData): Promise<Result> {
  const { supabase, company, user } = await requireStage("counter");
  const id = String(formData.get("id"));
  const all = await loadOpenBrakes(supabase, company.id);
  if (!all) { revalidatePath("/sheet/counter"); return { ok: false, error: NOT_READ }; }
  const b = all.find((x) => x.id === id);
  if (!b || !b.customer_words) { revalidatePath("/sheet/counter"); return { ok: false, gone: true, error: "このブレーキが見つかりませんでした。画面を読み込み直してください。" }; }
  // 封をした答え（根拠が事実）は、AIの案で置き換えない（直すときは「直す」から理由を書く）
  if (b.counter_message && (await isSealed(supabase, company.id, "brakes.counter_message", b.created_at, sealTag(b)))) { revalidatePath("/sheet/counter"); return { ok: false, error: "確認セッションで封をした答えは、AIの案で置き換えません。「直す」から理由を書いて直してください。" }; }
  // 前の答えは ⑥なぜなら・印ごと履歴に残す（あとで「この答えに戻す」で選び直せるように）
  const history = [...(b.counter_history ?? []), ...(b.counter_message ? [encodeCounter({ c: b.counter_message, b: b.because ?? null, t: b.because_tag ?? null, a: b.counter_by ?? null })] : [])].slice(-5);
  const profile = await loadProfileContext(supabase, company.id);
  if (!profile) { revalidatePath("/sheet/counter"); return { ok: false, error: NOT_READ }; }
  const drafts = await aiGuard(supabase, company.id, user.id, "counter.draft", () => draftCounters({ companyName: company.name, profile, items: [{ ...toIn(b), avoid: history.map((h) => decodeCounter(h).c) }] }));
  const d = drafts?.find((x) => x.id === id);
  if (!d) {
    revalidatePath("/sheet/counter");
    // AIの失敗そのもの（drafts が無い）は、画面の上と同じ理由を出す。AIは答えたがこの1枚の答えが無かったときも、黙って終わらせない
    const why = drafts ? null : await lastAiError(supabase, company.id, "counter.draft");
    return { ok: false, error: why ?? "AIに頼みましたが、別の答えが返りませんでした。いまの答えはそのままです。もう一度お試しください。" };
  }
  // AIを待つ間に、ブレーキの言葉（STEP 3）や提供価値・体験価値が直されていたら入れない（直す前の文への答えなので、「前に出た答え」にも入れない）
  const latest = await loadOpenBrakes(supabase, company.id);
  if (!latest) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
  const cur = latest.find((x) => x.id === id);
  if (!cur) { revalidatePath("/sheet/counter"); return { ok: false, gone: true, error: "AIを待つあいだに、このブレーキか組が別の画面で外されたため、AIの答えは入れていません。" }; }
  if (nl(cur.customer_words) !== nl(b.customer_words) || pairMoved(cur, b)) {
    revalidatePath("/sheet/counter");
    // 言葉が直されると前の答えは外れて空になり、この場所に「AIに別の答えを頼む」が出ない。次に押すものを分けて伝える
    return { ok: false, error: cur.counter_message?.trim()
      ? "AIを待つあいだに、ブレーキの言葉か、組の文が別の画面で直されたため、AIの答えは入れていません。いまの文を確かめて、もう一度頼んでください。"
      : "AIを待つあいだに、ブレーキの言葉が別の画面で直されたため、AIの答えは入れていません。前の答えは「前に出た答えから選ぶ」に移っています。新しい答えは、ここに書くか、画面の上の「AIの下書きを付ける」ボタンで頼めます。" };
  }
  // AIを待つ間に答えが直されていたら上書きしない（そのときはAIの答えを「前に出た答え」に入れて選べるようにする）
  let q = supabase.from("brakes").update({ counter_message: d.counter, because: d.because || null, because_tag: d.tag, counter_by: "ai", counter_approved_at: null, counter_history: history }).eq("id", id);
  q = b.counter_message ? q.eq("counter_message", b.counter_message) : q.is("counter_message", null);
  q = b.because ? q.eq("because", b.because) : q.is("because", null); // ⑥だけ直された場合も上書きしない
  const { data: upd, error: updErr } = await q.select("id");
  if (updErr) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
  const replaced = !!upd?.length;
  if (!replaced) {
    const { data: now } = await supabase.from("brakes").select("counter_history").eq("id", id).maybeSingle();
    const { data: kept, error: keepErr } = await supabase.from("brakes").update({ counter_history: [...((now?.counter_history as string[] | null) ?? []), encodeCounter({ c: d.counter, b: d.because || null, t: d.tag, a: "ai" })].slice(-5) }).eq("id", id).select("id");
    if (keepErr || !kept?.length) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "counter.draft", payload: { n: 1, redraft: true } });
  revalidatePath("/sheet/counter");
  if (!replaced) return { ok: false, error: "AIを待つあいだに答えが直されたので、いまの答えはそのままにしました。AIの答えは「前に出た答えから選ぶ」に入れてあります。" };
  return { ok: true };
}

/** ⑤⑥を 直す／承認する。直す画面からは結果を受け取り、保存できなかったときは編集欄を閉じずに知らせる */
export async function saveCounter(formData: FormData) { await doSaveCounter(formData); }
export async function saveCounterWithResult(formData: FormData): Promise<Result> { return doSaveCounter(formData); }

async function doSaveCounter(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("counter");
  const id = String(formData.get("id"));
  const action = String(formData.get("action")); // fix | approve | reopen
  // メンバーは承認・承認を外すができない（直すだけ。直した答えは担当者の承認待ち）
  if (isMember(profile) && action !== "fix") { revalidatePath("/sheet/counter"); return { ok: false, error: "承認・承認を外すは担当者が行います。" }; }
  const { data: b, error: readErr } = await supabase.from("brakes").select("id, row_id, status, customer_words, counter_message, because, because_tag, counter_by, counter_approved_at, counter_history, created_at, sheet_rows!inner(company_id, status)").eq("id", id).eq("sheet_rows.company_id", company.id).maybeSingle();
  if (readErr) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; } // 読めなかっただけのときに「見つかりませんでした」と言わない
  if (!b) { revalidatePath("/sheet/counter"); return { ok: false, error: "このブレーキが見つかりませんでした。画面を読み込み直してください。" }; }
  // 別の画面で外されたブレーキ・使う組から外れた組の答えは、保存しても一覧に出ない。黙って消えたように見せず、知らせる
  if (b.status !== "active" || (b.sheet_rows as unknown as { status: string }).status !== "active") { revalidatePath("/sheet/counter"); return { ok: false, gone: true, error: `このブレーキか組が、別の画面で先に外されていたため、${action === "fix" ? "答えは保存していません" : action === "approve" ? "承認していません" : "承認はそのままです"}。` }; }
  if (action === "fix") {
    const counter = cut(String(formData.get("counter") || "").trim(), MAX.value);
    const because = cut(String(formData.get("because") || "").trim(), MAX.value);
    const tag = String(formData.get("tag") || "hypothesis");
    if (!counter) { revalidatePath("/sheet/counter"); return { ok: false, error: "先回りの答えを入力してください（空白だけでは保存できません）。" }; }
    // 「直す」を開いているあいだに変わっていたら、そのまま保存しない（STEP 3 で言葉が直されると、前の言葉への答えが、新しい言葉への答えとして承認まで付くため。待つ間に付いたAIの答えや、別の人の直しも上書きしない）
    const tagNow = b.because_tag ?? "hypothesis";
    const wordsMoved = unseen(formData.get("base_words"), b.customer_words);
    if (wordsMoved || movedUnder(formData.get("base_counter"), b.counter_message, counter) || movedUnder(formData.get("base_because"), b.because, because) || (unseen(formData.get("base_tag"), tagNow) && tag !== tagNow)) {
      revalidatePath("/sheet/counter");
      return {
        ok: false, now: { words: b.customer_words ?? "", counter: b.counter_message ?? "", because: b.because ?? "", tag: tagNow },
        error: `まだ保存していません。編集欄を開いているあいだに、${wordsMoved ? "ブレーキの言葉が、別の画面で直されました" : "この答えが変わりました（AIの下書きが付いた、または別の画面で直された）"}。\n${wordsMoved ? `いまのブレーキの言葉：「${b.customer_words ?? ""}」\n` : ""}いま保存されている答え：「${b.counter_message || "（空）"}」　なぜなら「${b.because || "（空）"}」${b.counter_message ? `（${EVIDENCE_TAG_LABEL[tagNow] ?? "仮説"}）` : ""}\n御社が書き換えた欄はそのまま残し、書き換えていない欄だけ、この内容に入れ替えました。もう一度押すと、上の欄の内容で保存します。`,
      };
    }
    // 実際に保存する根拠タグ（メンバーは「事実」を付けられず「確認中」になる）。封の確認もこの値で行う（事実→確認中の格下げを記録なしにしない）
    // メンバーが文も印も変えずに送ったときは、元の「事実」を保つ。文を変えた答えや、新しく「事実」にするのは担当者の確認が要るので「確認中」
    const textChanged = nl(counter) !== nl(b.counter_message) || nl(because) !== nl(b.because);
    // メンバーが何も書き換えずに保存したときは、担当者の承認を外さない・「AIの下書き」の印を消さない
    if (isMember(profile) && counter === cut(nl(b.counter_message).trim(), MAX.value) && because === cut(nl(b.because).trim(), MAX.value) && tag === (b.because_tag ?? "hypothesis")) { revalidatePath("/sheet/counter"); return { ok: false, error: NO_CHANGE }; }
    const savedTag = isMember(profile) && tag === "fact" ? (sealTag(b) === "fact" && b.because_tag === "fact" && !textChanged ? "fact" : "verify") : TAGS.includes(tag) ? tag : "hypothesis";
    // メンバーの修正は担当者の承認待ちに戻るため、封をした答えをメンバーが変えると記録なしで封が外れる。封をした答えはメンバーには変えさせない
    if (isMember(profile) && (textChanged || savedTag !== (b.because_tag ?? "hypothesis")) && (await isSealed(supabase, company.id, "brakes.counter_message", b.created_at, sealTag(b)))) { revalidatePath("/sheet/counter"); return { ok: false, error: SEAL_ADMIN_ONLY }; }
    // 封（確認セッション②）：根拠が「事実」の答えは、変えるときに理由が要る（理由と変更前後を記録）
    const seal = await sealCheck({ supabase, companyId: company.id, userId: user.id, formData, changes: [
      { column: "brakes.counter_message", rowId: b.row_id, createdAt: b.created_at, before: b.counter_message, after: counter, tag: sealTag(b) },
      { column: "brakes.because", rowId: b.row_id, createdAt: b.created_at, before: b.because, after: because, tag: sealTag(b) },
      { column: "brakes.because_tag", rowId: b.row_id, createdAt: b.created_at, before: b.because_tag, after: savedTag, tag: sealTag(b) },
    ] });
    if (!seal.ok) { revalidatePath("/sheet/counter"); return { ok: false, error: SEAL_NEEDS_REASON }; }
    // 直す前の答えも履歴に残す（直したあとで、前の答えに戻したくなったとき用）
    const changed = !!b.counter_message && (nl(b.counter_message) !== counter || nl(b.because) !== because);
    const history = changed ? [...((b.counter_history as string[] | null) ?? []), encodeCounter({ c: b.counter_message as string, b: (b.because as string | null) ?? null, t: (b.because_tag as string | null) ?? null, a: (b.counter_by as string | null) ?? null })].slice(-5) : undefined;
    // 保存できなかったとき（失敗、または1行も変わらなかった）は、できたことにしない。編集欄は閉じず、書いた文を残す。見直しの記録も残さない
    const { data: saved, error: saveErr } = await supabase.from("brakes").update({ counter_message: counter, because: because || null, because_tag: savedTag, counter_by: "customer", counter_approved_at: isMember(profile) ? null : new Date().toISOString(), ...(history ? { counter_history: history } : {}) }).eq("id", id).select("id");
    if (saveErr || !saved?.length) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
    await seal.record(); // 封の変更の記録は、保存できたあとに書く
    await supabase.from("sheet_row_reviews").insert({ row_id: b.row_id, column_key: "counter_message", action: "fix", before_text: b.counter_message, after_text: counter, reviewer_id: user.id });
  } else if (action === "approve") {
    // 画面で見ていた答えと、いまの答えが違う（別のタブでAIの別案などに変わった）ときは承認しない
    // 「なぜなら」とその印も同じ（更新前の画面から届いたときは、欄が無いので確かめない）
    const becMoved = formData.has("shown_because") && nl(String(formData.get("shown_because"))) !== nl(b.because);
    const tagMoved = formData.has("shown_tag") && String(formData.get("shown_tag")) !== (b.because_tag ?? "hypothesis");
    if (nl(String(formData.get("shown") ?? "")) !== nl(b.counter_message) || becMoved || tagMoved) { revalidatePath("/sheet/counter"); return { ok: false, error: "この答え（「なぜなら」と根拠の印を含みます）は、別の画面で先に変わっていたため、承認していません。いま出ている答えを確かめて、まだ承認していないときは、もう一度「このままでよい」を押してください。" }; }
    // 保存できなかったとき（失敗、または1行も変わらなかった）は、承認したことにしない。見直しの記録・操作の記録も残さない
    const { data: saved, error: saveErr } = await supabase.from("brakes").update({ counter_approved_at: new Date().toISOString() }).eq("id", id).select("id");
    if (saveErr || !saved?.length) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
    await supabase.from("sheet_row_reviews").insert({ row_id: b.row_id, column_key: "counter_message", action: "approve", before_text: b.counter_message, after_text: b.counter_message, reviewer_id: user.id });
  } else if (action === "reopen") {
    // 封をした答えは「承認を外す」で封の外に出さない（外すと理由なしで書き換えられるようになるため）
    if (await isSealed(supabase, company.id, "brakes.counter_message", b.created_at, sealTag(b))) { revalidatePath("/sheet/counter"); return { ok: false, error: "確認セッションで封をした答えは、承認を外せません。" }; }
    const { data: saved, error: saveErr } = await supabase.from("brakes").update({ counter_approved_at: null }).eq("id", id).select("id");
    if (saveErr || !saved?.length) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
  } else return { ok: false };
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "counter.save", payload: { action } });
  revalidatePath("/sheet/counter");
  return { ok: true };
}

/** 前に出た答え（履歴）の1つを、いまの答えに戻す。いまの答えは履歴に回す。保存できなかったときは理由を返す（画面がその答えの下に知らせる） */
export async function restoreCounter(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("counter");
  const id = String(formData.get("id"));
  // 位置ではなく中身で探す（別のタブでAIの別案を頼むと履歴の並びがずれるため）
  const entry = String(formData.get("entry") ?? "");
  const { data: b, error: readErr } = await supabase.from("brakes").select("id, row_id, status, counter_message, because, because_tag, counter_by, counter_approved_at, counter_history, created_at, sheet_rows!inner(company_id, status, seq)").eq("id", id).eq("sheet_rows.company_id", company.id).maybeSingle();
  // 読めなかっただけのときに「見つかりませんでした」と言わない
  if (readErr) { revalidatePath("/sheet/counter"); return { ok: false, error: "答えを戻せませんでした。少し待って、もう一度お試しください。" }; }
  if (!b) { revalidatePath("/sheet/counter"); return { ok: false, error: "このブレーキが見つかりませんでした。画面を読み込み直してください。" }; }
  // 別の画面で外されたブレーキ・使う組から外れた組は、戻しても一覧に出ない（「直す」と同じ）
  const row = b.sheet_rows as unknown as { status: string; seq: number };
  if (b.status !== "active" || row.status !== "active") { revalidatePath("/sheet/counter"); return { ok: false, gone: true, error: "このブレーキか組が、別の画面で先に外されていたため、答えは戻していません。" }; }
  if (b.counter_message && (await isSealed(supabase, company.id, "brakes.counter_message", b.created_at, sealTag(b)))) { revalidatePath("/sheet/counter"); return { ok: false, error: "確認セッションで封をした答えは、前の答えに戻せません。" }; } // 封をした答えは戻さない
  const hist = ((b.counter_history as string[] | null) ?? []).slice();
  const idx = hist.lastIndexOf(entry);
  if (!entry || idx < 0) { revalidatePath("/sheet/counter"); return { ok: false, error: "選んだ答えは、前に出た答えの一覧から無くなっていたため、戻していません。いま出ている答えを確かめてください。" }; }
  const picked = decodeCounter(hist[idx]);
  hist.splice(idx, 1);
  if (b.counter_message) hist.push(encodeCounter({ c: b.counter_message as string, b: (b.because as string | null) ?? null, t: (b.because_tag as string | null) ?? null, a: (b.counter_by as string | null) ?? null }));
  // 保存できなかったとき（失敗、または1行も変わらなかった）は、戻したことにしない。見直しの記録・操作の記録も残さない
  const { data: saved, error: saveErr } = await supabase.from("brakes").update({
    counter_message: cut(picked.c, MAX.value), because: picked.b ? cut(picked.b, MAX.value) : null,
    // メンバーは「事実」を付けられない（直すときと同じ。戻した答えも「確認中」にして担当者の承認を待つ）
    because_tag: picked.t && TAGS.includes(picked.t) ? (isMember(profile) && picked.t === "fact" ? "verify" : picked.t) : "hypothesis",
    counter_by: picked.a === "customer" ? "customer" : "ai", counter_approved_at: null, counter_history: hist.slice(-5),
  }).eq("id", id).select("id");
  if (saveErr || !saved?.length) { revalidatePath("/sheet/counter"); return { ok: false, error: SAVE_FAILED }; }
  await supabase.from("sheet_row_reviews").insert({ row_id: b.row_id, column_key: "counter_message", action: "fix", before_text: b.counter_message, after_text: picked.c, reviewer_id: user.id });
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "counter.save", payload: { action: "restore" } });
  revalidatePath("/sheet/counter");
  // 答えは選んだ場所より上で入れ替わり、承認も外れる。何が起きて、次に何をすればよいかを知らせる
  const next = hasHole(picked.c) || hasHole(picked.b) ? "空欄（○ など）が残っているので、「穴を埋める・直す」から埋めてください。" : isMember(profile) ? "この答えでよいかは、御社の担当者（主担当）が見て承認します。" : "この答えでよければ「このままでよい」を押してください。";
  return { ok: true, done: `No.${row.seq} の組の答えを、選んだ答えに入れ替えました${b.counter_approved_at ? "（承認は外れました）" : ""}。${next}${b.counter_message ? "いままでの答えは、「前に出た答えから選ぶ」に残っています。" : ""}` };
}
