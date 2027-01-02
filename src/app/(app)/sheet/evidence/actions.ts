"use server";
import { isSealed, recordSealChange } from "@/server/seals";
import { revalidatePath } from "next/cache";
import { requireStage } from "@/server/stageGuard";
import { isMember } from "@/lib/session";
import { aiGuard, noteReadFailure } from "@/server/aiGuard";
import { loadProfileContext } from "@/server/profile";
import { findEvidenceCandidates, EVIDENCE_READ, type RowIn } from "@/server/evidence";
import { CLAIM_RE, KIND_SET, STRENGTH_OF, buildClaims, triedKey, claimKey, claimRefOf } from "@/lib/evidence";
import { cut, oneLine, q } from "@/lib/limits";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 6;
const back = () => revalidatePath("/sheet/evidence");
type Result = { ok: boolean; error?: string; /** 足した証拠が、担当者の採用待ちになった（メンバーが足したとき） */ waiting?: boolean; /** できたことの文（押す前には決まらないとき） */ done?: string; /** 組が別の画面で保留・却下になり、書いた欄ごと一覧から消えるとき */ moved?: boolean };
/** できなかった操作の終わり方：画面を描き直し（送信中の表示を残さない）、理由を返す */
const failed = (error: string): Result => { back(); return { ok: false, error }; };
const NOT_SAVED = "保存できませんでした。少し待って、もう一度お試しください。";
const CHANGED = "この証拠は、別の画面で先に変わっていました。いま出ている内容を確かめてから、もう一度お選びください。";

type Sb = Awaited<ReturnType<typeof requireStage>>["supabase"];

/** 組（と、その組のブレーキ）が御社のものか */
async function ownRow(supabase: Sb, companyId: string, rowId: string) {
  if (!UUID.test(rowId)) return null;
  const { data } = await supabase.from("sheet_rows").select("id").eq("id", rowId).eq("company_id", companyId).eq("status", "active").maybeSingle();
  return data;
}

/** その組の、いまの主張（ref → 文）。ブレーキは、その組のものだけ。withDropped：STEP 3 で外したブレーキも入れる */
async function claimsOf(supabase: Sb, companyId: string, rowId: string, withDropped = false) { return (await readClaims(supabase, companyId, rowId, withDropped)).claims; }

/** claimsOf と同じ。読めなかったか（readFailed）も返す */
async function readClaims(supabase: Sb, companyId: string, rowId: string, withDropped = false) {
  const [{ data: row, error: rowErr }, { data: brakes, error: bErr }] = await Promise.all([
    supabase.from("sheet_rows").select("because_phrase, because_tag").eq("id", rowId).eq("company_id", companyId).maybeSingle(),
    supabase.from("brakes").select("id, customer_words, counter_message, because, because_tag").eq("row_id", rowId).in("status", withDropped ? ["active", "dropped"] : ["active"]),
  ]);
  return { claims: row ? buildClaims(row, brakes ?? []) : [], readFailed: !!(rowErr || bErr) };
}

/** 証拠を自分で入れる（採用済みとして保存）。保存できなかったときは理由を返す（フォームは書いた文を残して知らせる） */
export async function addEvidence(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("evidence");
  const rowId = String(formData.get("row_id") ?? "");
  if (!UUID.test(rowId)) return failed("この組が見つかりませんでした。画面を読み込み直してください。");
  const { data: row, error: rowErr } = await supabase.from("sheet_rows").select("status").eq("id", rowId).eq("company_id", company.id).maybeSingle();
  // 読み書きに失敗したときは、画面を描き直さない（描き直しでも読めないと、書いた文ごと欄が消えるため）
  if (rowErr) { console.error("evidence.add read", rowErr.code); return { ok: false, error: NOT_SAVED }; }
  if (!row) return failed("この組が見つかりませんでした。画面を読み込み直してください。");
  // 組が別の画面で保留・却下になっていると、欄ごと一覧から消える。書いた文は画面の下に残す（EvidenceAddForm）
  if (row.status !== "active") return { ...failed("この組は、別の画面で先に保留か却下になっていたため、証拠は足していません。組は、STEP 1 の一覧に残っています。"), moved: true };
  const content = cut(String(formData.get("content") ?? "").trim(), 2000);
  const kind = String(formData.get("kind") ?? "");
  if (!content || !KIND_SET.has(kind)) { back(); return { ok: false, error: "証拠の内容を入力してください（空白だけでは足せません）。" }; }
  const ref = String(formData.get("claim_ref") ?? "");
  const what = oneLine(formData.get("what"), 600);
  // どの主張かは、その組のいまの主張から決める（他の組のブレーキは選べない。主張の文の指紋もつける）
  const now = CLAIM_RE.test(ref) ? await readClaims(supabase, company.id, rowId) : null;
  if (now?.readFailed) return { ok: false, error: NOT_SAVED };
  const claim = now?.claims.find((c) => c.ref === ref);
  // 選んだ「なぜなら」が外された・書き直されたときは、黙って「その他」や、見ていない文への証拠として足さない
  const seenKey = formData.get("claim_key");
  if (ref && (!claim || (seenKey && String(seenKey) !== claimKey(claim.ref, claim.text)))) {
    back();
    return { ok: false, error: "選んだ「なぜなら」が別の画面で変わっていたため、まだ足していません。書いた文は残しています。「どの『なぜなら』を裏づけるか」を確かめてから、もう一度押してください。" };
  }
  const { error } = await supabase.from("evidences").insert({
    row_id: rowId, content, kind, strength: STRENGTH_OF[kind], status: isMember(profile) ? "candidate" : "adopted", created_by: "customer", // メンバーが足した証拠は担当者の採用待ち
    source: oneLine(formData.get("source"), 300) || null,
    claim_ref: claim ? claimKey(claim.ref, claim.text) : null, what: what || null,
  });
  // 保存できなかったときは、足したことにしない（記録も残さない）。DBのエラー文はお客様に見せず、サーバのログにだけ残す
  if (error) {
    console.error("evidence.add save", error.code, error.message);
    return { ok: false, error: NOT_SAVED };
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "evidence.add" });
  back();
  return { ok: true, waiting: isMember(profile) };
}

/** AIの候補を採用する／見送る、採用した証拠を取り下げる（担当者だけ）。できなかったときは理由を返す */
export async function decideEvidence(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("evidence");
  if (isMember(profile)) return failed("採用・見送り・取り下げは担当者が行います。");
  const id = String(formData.get("id") ?? "");
  const action = String(formData.get("action") ?? ""); // accept | drop
  let unsure = false; // 取り下げはできたが、証拠が残っているかを確かめられず、「事実」の印を見直せなかったか
  let lowered = false; // 取り下げで「事実」の印が「要確認」に戻ったか
  // 早く戻るときも画面を描き直す（描き直さないと、押したボタンの「少々お待ちください…」が1分残り、別のタブで先に見送った候補も消えない）
  if (!UUID.test(id)) return failed(CHANGED);
  const { data: ev, error: evErr } = await supabase.from("evidences").select("id, row_id, status, claim_ref, created_at, sheet_rows!inner(company_id)").eq("id", id).eq("sheet_rows.company_id", company.id).maybeSingle();
  if (evErr) { console.error("evidence.resolve read", evErr.code); return { ok: false, error: NOT_SAVED }; } // 読めなかっただけのときに「別の画面で変わっていた」と言わない
  if (!ev) return failed(CHANGED);
  // 画面で見ていた状態と違う（候補を別の画面で先に採用した）ときは、古い画面の「見送る」で採用済みの証拠を消さない
  if (String(formData.get("seen") ?? "") !== ev.status) return failed(CHANGED);
  if (action === "accept" && ev.status === "candidate") {
    // 画面を開いたあとに、組が保留・却下になった、または裏づける「なぜなら」が書き直された・外されたときは、見ていない文への証拠として採用しない
    //（「書き直す前の文」と出ている候補は、承知のうえの採用なので止めない）
    if (!(await ownRow(supabase, company.id, ev.row_id))) return failed("この候補の組は、別の画面で保留・却下になったか、いまの内容を確かめられなかったため、まだ採用していません。画面を確かめてから、もう一度お試しください。");
    if (formData.get("fits") === "1" && ev.claim_ref && !(await claimsOf(supabase, company.id, ev.row_id)).some((c) => claimKey(c.ref, c.text) === ev.claim_ref)) return failed("この候補が裏づける「なぜなら」が、別の画面で変わっていたか、いまの内容を確かめられなかったため、まだ採用していません。いまの「なぜなら」を確かめてから、もう一度お選びください。");
    const kind = String(formData.get("kind") ?? "");
    // 保存できなかったとき（失敗、または1行も変わらなかった）は、採用したことにしない（操作の記録も残さない）
    const { data: saved, error: saveErr } = await supabase.from("evidences").update({ status: "adopted", ...(KIND_SET.has(kind) ? { kind, strength: STRENGTH_OF[kind] } : {}) }).eq("id", id).select("id");
    if (saveErr || !saved?.length) { if (saveErr) console.error("evidence.accept save", saveErr.code, saveErr.message); return failed(NOT_SAVED); }
  } else if (action === "drop") {
    // 確認セッション③で封をした証拠（封の時点で採用済み）は取り下げない
    if (ev.status === "adopted" && (await isSealed(supabase, company.id, "evidences.status", ev.created_at))) return failed("確認セッション③で封をした証拠は、取り下げられません。");
    // 証拠は組（sheet_rows）ではないので、見送り・取り下げは消してよい
    // 消せなかったとき（失敗、または1行も消えなかった）は、見送り・取り下げをしたことにしない（操作の記録を残さない）。
    // 下の印の見直しは、いまの証拠を数え直すだけなので、そのまま行う（消せていなければ印は下がらない）
    const { data: gone, error: delErr } = await supabase.from("evidences").delete().eq("id", id).eq("status", ev.status).select("id");
    const dropped = !delErr && !!gone?.length;
    if (delErr) console.error("evidence.drop save", delErr.code, delErr.message);
    // 採用済みの証拠を取り下げて、その主張の証拠が無くなったら、「事実」の印を「要確認」に戻す
    const ref = claimRefOf(ev.claim_ref);
    if (ev.status === "adopted" && ref && ev.claim_ref) {
      // いまの主張の文につけた証拠が残っていれば戻さない（書き直す前の文の証拠を取り下げただけのときは「事実」のまま）
      // 外したブレーキも見る（見ないと、証拠を取り下げてからブレーキを戻したとき、証拠が無いのに「事実」のまま戻る）
      const cur = (await claimsOf(supabase, company.id, ev.row_id, true)).find((c) => c.ref === ref);
      const { count, error: countErr, status: countStatus } = cur ? await supabase.from("evidences").select("id", { count: "exact", head: true }).eq("row_id", ev.row_id).eq("claim_ref", claimKey(cur.ref, cur.text)).eq("status", "adopted") : { count: 0, error: null, status: 200 };
      const countFailed = !!countErr || count === null;
      if (countFailed) console.error("evidence.drop count", countStatus); // 数を読めなかったときは「証拠が無くなった」とみなさず、印を下げない
      // 封をした「事実」は、証拠を取り下げても下げない（下げると仮封になり、理由なしで書き換えられてしまうため）
      // 封のあとに足した組・ブレーキは封の対象ではないので、作った日時も渡す（読めなかったときは null＝封の対象として下げない）
      const { data: made } = !cur ? { data: null } : ref === "row"
        ? await supabase.from("sheet_rows").select("created_at").eq("id", ev.row_id).eq("company_id", company.id).maybeSingle()
        : await supabase.from("brakes").select("created_at").eq("id", ref.slice(6)).eq("row_id", ev.row_id).maybeSingle();
      const sealedFact = cur ? await isSealed(supabase, company.id, ref === "row" ? "sheet_rows.because_tag" : "brakes.because_tag", made?.created_at ?? null, "fact").catch(() => true) : false; // 封を読めなかったときは、封ありとして下げない（証拠はもう消してあるので、ここでは止めない）
      if (cur && !countFailed && !count && ev.claim_ref === claimKey(cur.ref, cur.text) && !sealedFact) {
        const { data: low } = ref === "row"
          ? await supabase.from("sheet_rows").update({ because_tag: "verify" }).eq("id", ev.row_id).eq("company_id", company.id).eq("because_tag", "fact").select("id")
          : await supabase.from("brakes").update({ because_tag: "verify" }).eq("id", ref.slice(6)).eq("row_id", ev.row_id).eq("because_tag", "fact").select("id");
        lowered = !!low?.length;
      }
      unsure = !!cur && countFailed && ev.claim_ref === claimKey(cur.ref, cur.text) && cur.tag === "fact" && !sealedFact;
    }
    if (!dropped) return failed(NOT_SAVED);
  } else return failed(CHANGED);
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: `evidence.${action}` });
  back();
  return { ok: true, ...(lowered ? { done: "証拠を取り下げました。裏づける証拠が無くなったため、その「なぜなら」の印を「事実」から「要確認」に戻しました。" } : unsure ? { done: `証拠を取り下げました。印は「事実」のままです（残りの証拠を確かめられませんでした）。証拠がもう無いときは、${claimRefOf(ev.claim_ref) === "row" ? "STEP 5" : "STEP 4"} の「直す」で印を変えてください。` } : {}) };
}

const CLAIM_CHANGED = "この「なぜなら」か、ついている証拠が、別の画面で先に変わっていました。いま出ている内容を確かめてから、もう一度お選びください。";

/** 証拠がついた「なぜなら」の印を事実に変える（担当者だけ。証拠が1件以上ついているときだけ）。できなかったときは理由を返す */
export async function markClaimFact(formData: FormData): Promise<Result> {
  const { supabase, company, user, profile } = await requireStage("evidence");
  if (isMember(profile)) return failed("「事実」に変えるのは担当者が行います。");
  const rowId = String(formData.get("row_id") ?? "");
  const ref = String(formData.get("claim_ref") ?? "");
  if (!CLAIM_RE.test(ref) || !(await ownRow(supabase, company.id, rowId))) return failed(CLAIM_CHANGED);
  // いまの主張の文につけた証拠だけを数える（書き直す前の文につけた証拠では「事実」にしない）
  const claim = (await claimsOf(supabase, company.id, rowId)).find((c) => c.ref === ref);
  if (!claim) return failed(CLAIM_CHANGED);
  const { count, error: countErr, status: countStatus } = await supabase.from("evidences").select("id", { count: "exact", head: true }).eq("row_id", rowId).eq("claim_ref", claimKey(claim.ref, claim.text)).eq("status", "adopted");
  if (countErr || count === null) { console.error("evidence.fact count", countStatus); return failed(NOT_SAVED); }
  if (!count) return failed(CLAIM_CHANGED);
  if (ref === "row") {
    const { data: r } = await supabase.from("sheet_rows").select("because_tag, created_at").eq("id", rowId).eq("company_id", company.id).maybeSingle();
    // 印を変えられなかったとき（失敗、または1行も変わらなかった）は、封の記録にも操作の記録にも「事実に変更」と残さない
    const { data: saved, error: saveErr } = await supabase.from("sheet_rows").update({ because_tag: "fact" }).eq("id", rowId).eq("company_id", company.id).select("id");
    if (saveErr || !saved?.length) { if (saveErr) console.error("evidence.fact save", saveErr.code, saveErr.message); return failed(NOT_SAVED); }
    // 「事実」になると封の対象に入る。いつ・なぜ封の中に入ったかを、封の記録に残す
    if (r && r.because_tag !== "fact") await recordSealChange(supabase, company.id, user.id, { column: "sheet_rows.because_tag", rowId, createdAt: r.created_at, before: r.because_tag, after: "fact", tag: "fact" }, "証拠がそろったため「事実」に変更");
  } else {
    const { data: br } = await supabase.from("brakes").select("because_tag, created_at").eq("id", ref.slice(6)).eq("row_id", rowId).maybeSingle();
    const { data: saved, error: saveErr } = await supabase.from("brakes").update({ because_tag: "fact" }).eq("id", ref.slice(6)).eq("row_id", rowId).select("id");
    if (saveErr || !saved?.length) { if (saveErr) console.error("evidence.fact save", saveErr.code, saveErr.message); return failed(NOT_SAVED); }
    if (br && br.because_tag !== "fact") await recordSealChange(supabase, company.id, user.id, { column: "brakes.because_tag", rowId, createdAt: br.created_at, before: br.because_tag, after: "fact", tag: "fact" }, "証拠がそろったため「事実」に変更");
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "evidence.fact", payload: { ref } });
  back();
  return { ok: true };
}

/** AIに、資料・面談記録から証拠の候補を探してもらう（まだ証拠も候補も無い組から BATCH 組ずつ） */
export async function requestEvidenceCandidates() {
  const { supabase, company, user } = await requireStage("evidence");
  const [{ data: rows, error: rowsErr }, { data: brakes, error: brErr }, { data: evs, error: evErr }, ctx, { data: tried, error: triedErr }] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq, rank, value_raw, experience_value, experience_value_v1, because_phrase, because_tag").eq("company_id", company.id).eq("status", "active"),
    supabase.from("brakes").select("id, row_id, customer_words, counter_message, because, because_tag, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id).eq("status", "active"),
    supabase.from("evidences").select("row_id, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", company.id),
    loadProfileContext(supabase, company.id, EVIDENCE_READ), // 「見つからなかった」組は二度と探さないので、資料・記録は下書きのときより長く渡す
    supabase.from("activity_log").select("payload").eq("company_id", company.id).eq("event", "evidence.draft"),
  ]);
  // 御社の内容（説明・資料・組・証拠）を読めなかったときは、AIに頼まずに知らせる（材料なしで「見つからなかった」とすると、その組は二度と探さなくなる）
  if (!ctx || rowsErr || brErr || evErr || triedErr) {
    console.error("evidence.draft read", rowsErr?.code, brErr?.code, evErr?.code, triedErr?.code);
    await noteReadFailure(supabase, company.id, user.id, "evidence.draft");
    back(); return;
  }
  // 証拠・候補がある組と、AIが一度探して見つからなかった組は、もう一度は探さない（同じ材料なら結果は変わらないため）
  const has = new Set((evs ?? []).map((e) => e.row_id));
  const triedSet = new Set((tried ?? []).flatMap((t) => ((t.payload as { tried?: string[] } | null)?.tried ?? [])));
  const ordered = (rows ?? []).filter((r) => r.value_raw && !has.has(r.id))
    .sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999) || a.seq - b.seq);
  const targets: RowIn[] = ordered.map((r) => ({
    id: r.id, value: r.value_raw as string, experience: r.experience_value ?? r.experience_value_v1,
    claims: buildClaims(r, (brakes ?? []).filter((b) => b.row_id === r.id)).map((c) => ({ ref: c.ref, label: c.label, text: c.text })),
  })).filter((t) => t.claims.length > 0 && !triedSet.has(triedKey(t.id, t.claims))).slice(0, BATCH);
  if (!targets.length) { back(); return; }
  // 材料はお客様の発言・事実だけ（AIの下書きのまま承認されていない説明や、競合の一覧は証拠にならない）
  // 面談の記録のうち「その場で作った組」は主張そのもの（証拠にすると自分で自分を裏づけることになる）なので外す
  const materials = Object.fromEntries(Object.entries(ctx)
    .filter(([k]) => !k.includes("AI下書き") && !k.includes("修正案") && !k.startsWith("競合") && !k.startsWith("対象"))
    .map(([k, v]) => [k, v.replace(/その場で作った組：\n[\s\S]*?(?=\n(?:メモ・資料：|書き起こし（抜粋）：|【)|\n\n|$)/g, "")]));
  // 文字を読めなかった資料（画像は除く）は、名前を知らせる（読んでいないのに「資料の中に見つかりませんでした」とだけ出さない）。
  // AIに頼む前に取る（待つ間に取り出しが済んだ資料も、今回のAIには渡っていないため）
  const { data: noText, error: noTextErr } = await supabase.from("company_documents").select("title, mime_type").eq("company_id", company.id).is("text_content", null);
  if (noTextErr) {
    console.error("evidence.draft unread", noTextErr.code);
    await noteReadFailure(supabase, company.id, user.id, "evidence.draft");
    back(); return;
  }
  const unread = (noText ?? []).filter((d) => !d.mime_type?.startsWith("image/")).map((d) => q(d.title, 60));
  const found = await aiGuard(supabase, company.id, user.id, "evidence.draft", () => findEvidenceCandidates({ companyName: company.name, materials, rows: targets }));
  if (!found) { back(); return; }
  const recs = found.slice(0, BATCH * 3).map((d) => ({
    row_id: d.row_id, claim_ref: d.claim_ref ? (() => { const c = targets.find((t) => t.id === d.row_id)?.claims.find((x) => x.ref === d.claim_ref); return c ? claimKey(c.ref, c.text) : null; })() : null, what: d.what || null, content: d.content, kind: d.kind, strength: STRENGTH_OF[d.kind],
    source: d.source || null, status: "candidate", created_by: "ai",
  }));
  // 待つ間に別の画面で候補・証拠が入った組には入れない（同じ候補が二重にならないように）。
  // 「なぜなら」や答えの文が直された組、保留・却下になった組にも入れない（直す前の文への候補が入ると、その組は「候補あり」になり、いまの文ではAIに探してもらえないため）
  const tids = targets.map((t) => t.id);
  const [{ data: nowEv, error: nowEvErr }, { data: nowRows, error: nowRowsErr }, { data: nowBr, error: nowBrErr }] = await Promise.all([
    supabase.from("evidences").select("row_id").in("row_id", tids),
    supabase.from("sheet_rows").select("id, because_phrase").eq("company_id", company.id).eq("status", "active").in("id", tids),
    supabase.from("brakes").select("id, row_id, counter_message, because").in("row_id", tids).eq("status", "active"),
  ]);
  // 読み直せなかったときは、入れずに知らせる（「探した」印もつけない）
  if (nowEvErr || nowRowsErr || nowBrErr) {
    console.error("evidence.draft reread", nowEvErr?.code, nowRowsErr?.code, nowBrErr?.code);
    await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "evidence.draft.error", payload: { msg: "save" } });
    back(); return;
  }
  const busy = new Set((nowEv ?? []).map((e) => e.row_id));
  // ブレーキの返る順は決まっていないので、並べ替えてから比べる
  const claimsKey = (cs: { ref: string; text: string }[]) => cs.map((c) => claimKey(c.ref, c.text)).sort().join("|");
  const nowBy = new Map((nowRows ?? []).map((r) => [r.id, claimsKey(buildClaims(r, (nowBr ?? []).filter((b) => b.row_id === r.id)))]));
  const moved = new Set(targets.filter((t) => !busy.has(t.id) && nowBy.has(t.id) && nowBy.get(t.id) !== claimsKey(t.claims)).map((t) => t.id));
  const gone = tids.filter((id) => !busy.has(id) && !nowBy.has(id));
  const skip = new Set([...busy, ...moved, ...gone]);
  const fresh = recs.filter((r) => !skip.has(r.row_id));
  if (fresh.length) {
    const { error } = await supabase.from("evidences").insert(fresh);
    if (error) {
      // 保存できなかったときは「探した」印をつけない（次にもう一度探せるように）
      await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "evidence.draft.error", payload: { msg: "保存できませんでした。時間をおいてもう一度お試しください。" } });
      console.error("evidence.draft save", error.code, error.message);
      back(); return;
    }
  }
  await supabase.from("activity_log").insert({ company_id: company.id, user_id: user.id, event: "evidence.draft", payload: { unread, n: fresh.length, rows: targets.length, moved: moved.size, gone: gone.length, tried: targets.filter((t) => !skip.has(t.id)).map((t) => triedKey(t.id, t.claims)) } });
  back();
}
