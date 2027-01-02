import "server-only";
import { complete, parseJson } from "@/server/ai/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { cut } from "@/lib/limits";
import { joinDocs } from "@/server/ai/context";
import { loadIntakeContext, loadDiagTexts, targetRule } from "@/server/intake";
import { extractCompanyDocs } from "@/server/extract";
import { FIT_CONDITIONS, BRAKE_LABEL } from "@/lib/diagnosis";

type Draft = {
  verdict: "fit" | "hold" | "unfit";
  verdict_reason: string;
  summary?: string;
  risk_line?: string;
  one_liner_before?: string;
  seeds?: { feature: string; experience: string; tag: "fact" | "verify" | "hypothesis" }[];
  brakes?: { kind: string; words: string }[];
  fit_reasons?: { condition_no: number; quote: string }[];
};

const VERDICT_JA: Record<string, string> = { fit: "適合", hold: "保留", unfit: "不適合" };

/**
 * 「適合診断を始める」：面談の記録（7問の答え・書き起こし・面談メモ・資料）から、
 * 判定の案と理由、お客様に見せる結果の下書きを作る。
 * - 判定案と理由は、記録の「判定（ベレネッツ用メモ）」に AI案として書く（判定そのものは変えない。決めるのはベレネッツ）
 * - 結果の下書きは「適合診断の結果を書く」の空いている欄にだけ入れる（書いてある欄は上書きしない。公開済みなら触らない）
 */
export async function startDiagnosis(companyId: string): Promise<{ verdict: string; filled: string[]; note: string }> {
  const admin = createAdminClient();
  const [{ data: c, error: cErr }, texts] = await Promise.all([admin.from("companies").select("name").eq("id", companyId).single(), loadDiagTexts(true)]); // 判定の手引きを読めないまま、手引きなしで判定させない
  if (cErr) { console.error("diag_draft.company", cErr.code); throw new Error("会社の情報を読み込めませんでした。少し待って、もう一度お試しください"); }
  const name = c?.name ?? "";
  const [intake, docsRes] = await Promise.all([loadIntakeContext(companyId, name, 30_000), extractCompanyDocs(companyId).catch(() => ({ docs: [], skipped: [], errors: [] }))]);
  if (!intake.notes && !intake.transcript && !intake.memos) throw new Error("面談の記録がまだありません。7問の答え、書き起こし、面談メモのどれかを入れてから始めてください");

  const docText = joinDocs(docsRes.docs, 8000);
  const user = `会社: ${name}
${targetRule(intake.target)}

あなたは、ベレネッツの45分の適合診断のあとに、判定の案と、お客様に見せる結果の下書きを作る。

言葉の区別（取り違えないこと）:
- 「お客様」「面談相手」= 診断を受けた会社（${name}）の経営者・担当者。材料の中で話しているのはこの人。
- 「買い手」= ${name} の商品・サービスを買う側（${name} のお客様）。${name} を選ぶかどうかを決める人。
判定は「適合」「保留」「不適合」のどれか。判定の手引きは次のとおり。
---
${texts.diag_guide ?? "（手引きは未登録）"}
---

材料（お客様が話したこと・事実だけを使う。ベレネッツ側の発言は材料にしない）:
${intake.notes ? "■ 面談の記録（7問の答え・追加で聞いたこと）\n" + intake.notes + "\n\n" : ""}${intake.transcript ? "■ 書き起こし（抜粋）\n" + intake.transcript + "\n\n" : ""}${intake.memos ? "■ 面談メモ・資料\n" + intake.memos + "\n\n" : ""}${docText ? "■ 会社資料・Webの抜粋\n" + docText + "\n\n" : ""}
適合の条件（fit_reasons の condition_no はこの番号）:
${FIT_CONDITIONS.map((f, i) => `${i + 1}. ${f}`).join("\n")}

ブレーキの種類（brakes の kind）: ${Object.entries(BRAKE_LABEL).map(([k, v]) => `${k}=${v}`).join(" / ")}

書き方:
- verdict_reason: 素材（選ばれている事実があるか）・言語化（差が言葉になっていないか）・姿勢（経営者が決める意思、時間、一緒に考える人）のそれぞれについて1〜2文。根拠になった発言を短く引用する。保留なら、時期を改める理由と、何が分かれば判断できるかを書く
- summary: お客様（面談相手）に見せるエグゼクティブサマリー。判定が適合または保留のときだけ書く（不適合なら省略）。300〜450字、です・ます調、面談相手に語りかける。順番は (1) 45分のお話で分かったこと（結論を先に）(2) 御社が選ばれている理由の核（お客様自身の言葉を引用して）(3) 足りないのは言葉だけ、という見立て（まだ言葉になっていない買い手のためらいに一言触れる）(4) 8週間で何が変わるか（「御社を一言で」が業種の説明から選ばれる理由に変わる）。段落は2〜4つ、空行で区切る。ほめ言葉で埋めない。どの会社でも言える文にしない。材料に無い数字・実績を書かない
- risk_line: 「ここを放っておくと、」に続く一文（80字以内）。面談相手が話した具体的な場面（相見積もり・値引き・失注・採用など）だけから書く。経営者が日常で痛感している言い方で。発言に無ければ省略
- one_liner_before: お客様が面談で自社を一言で言った言葉（聞いたまま。無ければ省略）
- seeds: 「選ばれる理由の候補」最大3つ。feature は「御社は〜できる」の「〜できる」の部分だけ。experience は「だから、お客様は〜と感じられる」の「〜と感じられる」の部分だけ。tag は発言や資料に根拠があれば fact、要確認なら verify、推測なら hypothesis
- brakes: 「買い手」が ${name} を選ぶ直前に抱く、まだ言葉になっていないためらい（最大2つ）。${name} が競合でなく自社を選んでもらう場面でのブレーキであって、面談相手がブランディングや本プログラムに進むことへの迷いではない。words は買い手の心の声として「本当にうちの規模でも頼めるのか」のような一文。面談相手が「お客様からよく〜と言われる」「失注のとき〜と言われた」と話した言葉を優先し、無ければ材料から読み取れる範囲で仮説として書く。読み取れなければ空配列
- seeds の experience も「買い手」の気持ち・状態の変化で書く（面談相手の気持ちではない）
- fit_reasons: 判定が適合または保留のとき、当てはまる条件（最大3つ）と、根拠になった発言の引用。quote は「……」とおっしゃった、の形
- どの会社でも言える言葉で埋めない。根拠の無い数字・固有名詞を作らない。材料に無いことは書かない。空欄でよい

JSONのみで返す:
{"verdict":"fit|hold|unfit","verdict_reason":"...","summary":"...","risk_line":"...","one_liner_before":"...","seeds":[{"feature":"...","experience":"...","tag":"fact|verify|hypothesis"}],"brakes":[{"kind":"distrust","words":"..."}],"fit_reasons":[{"condition_no":1,"quote":"..."}]}`;

  const text = await complete({ promptKey: "diag_draft", user, maxTokens: 4000 });
  const d = parseJson<Draft>(text);
  if (!d || !["fit", "hold", "unfit"].includes(d.verdict)) throw new Error("AIの答えを読み取れませんでした。もう一度お試しください");

  // 1) 判定案 → 記録の判定メモ（AI案として。判定そのものは変えない）
  const [{ data: cur, error: curErr }, { data: r, error: rErr }] = await Promise.all([
    admin.from("diagnosis_intakes").select("verdict_note").eq("company_id", companyId).maybeSingle(),
    admin.from("diagnosis_results").select("published_at, summary, risk_line, one_liner_before, seeds, brakes, fit_reasons").eq("company_id", companyId).maybeSingle(),
  ]);
  // いま書いてあるものを読めなかったときは、何も書かない（空とみなすと、手で書いた判定メモや、公開中の結果を、AIの下書きで上書きするため）
  if (curErr || rErr) { console.error("diag_draft.current", curErr?.code, rErr?.code); throw new Error("いまの判定メモと結果を読み込めなかったため、AIの判定案と下書きは入れていません。少し待って、もう一度お試しください"); }
  // 前のAIの理由は、手で書き足した文と見分けて消せないので、消さずに「前のAI判定案」と分かる見出しにして残す（見出しだけを外すと、ベレネッツが書いた理由に見える）
  const prev = (cur?.verdict_note ?? "").trim().replace(/^【AI判定案/gm, "【前のAI判定案");
  const aiNote = `【AI判定案：${VERDICT_JA[d.verdict]}】${new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}\n${(d.verdict_reason ?? "").trim()}`;
  const { error: noteErr } = await admin.from("diagnosis_intakes").update({ verdict_note: prev ? `${aiNote}\n\n${prev}` : aiNote, updated_at: new Date().toISOString() }).eq("company_id", companyId);
  if (noteErr) { console.error("diag_draft.note", noteErr.code); throw new Error("AIの判定案を保存できませんでした。少し待って、もう一度お試しください"); }

  // 2) 結果の下書き → 空いている欄にだけ
  const filled: string[] = [];
  if (r?.published_at) return { verdict: VERDICT_JA[d.verdict], filled, note: "結果は公開済みのため、下書きは入れていません（判定案だけ記録に書きました）" };
  const patch: Record<string, unknown> = { company_id: companyId, updated_at: new Date().toISOString() };
  const clean = (v: unknown) => String(v ?? "").trim();
  if (!r?.summary && clean(d.summary) && d.verdict !== "unfit") { patch.summary = cut(clean(d.summary), 2000); filled.push("エグゼクティブサマリー"); }
  if (!r?.risk_line && clean(d.risk_line) && d.verdict !== "unfit") { patch.risk_line = cut(clean(d.risk_line), 400); filled.push("放っておくとどうなるか"); }
  if (!r?.one_liner_before && clean(d.one_liner_before)) { patch.one_liner_before = cut(clean(d.one_liner_before), 200); filled.push("御社を一言で"); }
  const seeds = (d.seeds ?? []).map((x) => ({ feature: cut(clean(x.feature), 200), experience: cut(clean(x.experience), 200), tag: ["fact", "verify", "hypothesis"].includes(x.tag) ? x.tag : "hypothesis" })).filter((x) => x.feature).slice(0, 3);
  if (!(Array.isArray(r?.seeds) && r.seeds.length) && seeds.length) { patch.seeds = seeds; filled.push(`選ばれる理由の候補 ${seeds.length}`); }
  const brakes = (d.brakes ?? []).map((x) => ({ kind: BRAKE_LABEL[x.kind] ? x.kind : "distrust", words: cut(clean(x.words), 200) })).filter((x) => x.words).slice(0, 2);
  if (!(Array.isArray(r?.brakes) && r.brakes.length) && brakes.length) { patch.brakes = brakes; filled.push(`ブレーキ ${brakes.length}`); }
  const fit = (d.fit_reasons ?? []).map((x) => ({ condition: FIT_CONDITIONS[Number(x.condition_no) - 1] ?? "", quote: cut(clean(x.quote), 300) })).filter((x) => x.condition).slice(0, 3);
  if (!(Array.isArray(r?.fit_reasons) && r.fit_reasons.length) && fit.length && d.verdict !== "unfit") { patch.fit_reasons = fit; filled.push(`適合の理由 ${fit.length}`); }
  if (filled.length) {
    const { error } = await admin.from("diagnosis_results").upsert(patch, { onConflict: "company_id" });
    if (error) throw new Error("下書きを保存できませんでした：" + error.message);
  }
  return { verdict: VERDICT_JA[d.verdict], filled, note: "" };
}
