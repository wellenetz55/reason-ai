import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { aiText, complete, parseJson } from "@/server/ai/client";
import { contextText } from "@/server/ai/context";
import { forWhom } from "@/lib/forWhom";
import { MAX } from "@/lib/limits";

export { FACETS, type FacetKey } from "@/lib/facets";
import { FACETS, type FacetKey } from "@/lib/facets";

/** AIの返答がJSONの配列として読めなければ失敗にする（途中で切れた返答を「0件成功」にしない） */
function arrayOrThrow<T>(v: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(v)) throw new Error(`${name}: AIの返答を読み取れませんでした`);
  return v;
}

/** Today's facet by day index within the divergence period and the current round. */
export function facetForToday(rowsByFacet: Record<string, number>, maxRound: number) {
  // pick the thinnest facet; ties → facet order
  let best: (typeof FACETS)[number] = FACETS[0];
  let min = Infinity;
  for (const f of FACETS) {
    const n = rowsByFacet[f.key] ?? 0;
    if (n < min) {
      min = n;
      best = f;
    }
  }
  const round = Math.max(1, maxRound || 1);
  return { facet: best, round };
}

/** その面の問い。strict：読めなかったら失敗にする（AIに渡すとき。問いが抜けたまま頼むと、面とずれた案が出るため） */
export async function loadFacetPrompt(facet: FacetKey, round: number, strict = false) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("method_facets")
    .select("prompt_template, helper_examples")
    .eq("facet", facet)
    .eq("round", Math.min(round, 3))
    .maybeSingle();
  if (error) { console.error("loadFacetPrompt", error.code); if (strict) throw new Error("問いを読み込めませんでした。少し待って、もう一度お試しください"); }
  return data;
}

type DraftRow = {
  experience?: string; value: string; target?: string; one_liner?: string; source?: string };

/** AI drafts 3–5 candidate rows for a facet from company context + existing rows. */
export async function draftRows(opts: {
  companyName: string;
  summary: Record<string, string>;
  facet: FacetKey;
  round: number;
  existing: string[];
}): Promise<DraftRow[]> {
  const f = FACETS.find((x) => x.key === opts.facet)!;
  const tpl = await loadFacetPrompt(opts.facet, opts.round, true);
  const user = `会社: ${opts.companyName}
御社の説明・聞き取り・面談記録・競合（承認済みを優先）:
${contextText(opts.summary, 9000)}

今日の面: ${f.label}（${f.hint}）
周回: ${opts.round}（1=広く / 2=細分化・マイクロニッチ / 3=面の掛け合わせ）
${tpl?.prompt_template ? "問いの指針: " + tpl.prompt_template : ""}

既に出ている提供価値（重複しないこと）:
${opts.existing.slice(-60).map((e, i) => `${i + 1}. ${e.slice(0, 300)}`).join("\n").slice(0, 15000) || "（まだ無い）"}

この面で、まだ出ていない提供価値・体験価値を3〜5組。御社の説明や資料にある事実・言葉を使う。どの会社でも言える一般論（丁寧なヒアリング、迅速な対応、分かりやすい説明 など）は出さない。
value（提供価値）: 主語は自社、「〜できる」で終える。特徴・事実。
experience（体験価値）: 主語はお客様、「〜と感じることができる」で終える。value の「だから」の先。
「御社は value。だから、お客様は experience」と読んで自然であること。根拠がサマリーに無いものは source に "仮説" と書く。
JSONのみで返す: [{"value":"...","experience":"...","target":"誰向けか","one_liner":"中学生に説明する一言","source":"サマリーのどこ / 仮説"}]`;
  const text = await complete({ promptKey: "diverge", user, maxTokens: 4000 }); // 長めの答えでも途中で切れない長さ（切れると1組も使えず、押し直しても同じになる）
  return arrayOrThrow(parseJson<DraftRow[]>(text), "row_draft").filter((d) => d && typeof d === "object" && typeof (d as { value?: unknown }).value === "string")
    // 「誰向け」などを並べて返したとき（["…","…"]）も、記号のまま画面に出さず、長すぎて保存できないことも起こさない
    .map((d) => ({ ...d, target: aiText(d.target, MAX.target, "、") || undefined, one_liner: aiText(d.one_liner, MAX.value, "、") || undefined, source: aiText(d.source, 300, "、") || undefined }));
}

/** 体験価値が空の行に、「だから、お客様は〜と感じることができる」の下書きを付ける */
export async function draftExperiences(opts: { companyName: string; summary: Record<string, string>; rows: { id: string; value: string; target: string | null }[] }): Promise<{ id: string; experience: string }[]> {
  if (opts.rows.length === 0) return [];
  const user = `会社: ${opts.companyName}
御社の説明・聞き取り・面談記録・競合（承認済みを優先）:
${contextText(opts.summary, 9000)}

次の提供価値（御社は〜できる）それぞれに、体験価値を1つずつ書く。
体験価値: 主語はお客様、「〜と感じることができる」で終える。「御社は〔提供価値〕。だから、お客様は〔体験価値〕」と読んで自然であること。
機能の言い換えではなく、お客様の気持ち・状態の変化を書く。

${opts.rows.map((r) => `- id:${r.id} / ${r.value}${r.target ? "（" + forWhom(r.target) + "）" : ""}`).join("\n")}

JSONのみで返す: [{"id":"...","experience":"..."}]`;
  const text = await complete({ promptKey: "diverge", user, maxTokens: 4000 }); // 長めの答えでも途中で切れない長さ（切れると1組も使えず、押し直しても同じになる）
  return arrayOrThrow(parseJson<{ id: string; experience: string }[]>(text), "experience_draft").filter((d) => d && typeof d.id === "string" && typeof d.experience === "string");
}
