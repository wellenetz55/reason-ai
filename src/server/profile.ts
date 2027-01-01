import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aiText, complete, parseJson, loadFixedText } from "@/server/ai/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureDocTexts, extractCompanyDocs } from "@/server/extract";
import { PROFILE_ITEMS } from "@/lib/profileItems";
import { MAX, q } from "@/lib/limits";
import { joinDocs, shareLimit } from "@/server/ai/context";
import { loadIntakeContext, targetRule } from "@/server/intake";
import { loadMeetingContext } from "@/server/meetingRecords";

/** AIの返答がJSONの配列として読めなければ失敗にする（途中で切れた返答を「0件成功」にしない） */
function arrayOrThrow<T>(v: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(v)) throw new Error(`${name}: AIの返答を読み取れませんでした`);
  return v;
}

/** AIに渡す資料の合計の長さ */
const CORPUS_MAX = 120_000;

type DraftItem = { key: string; draft: string; tag: "fact" | "verify" | "hypothesis"; source: string };

/**
 * AIが出所を「資料2」のような番号で書いたとき、資料の名前に直す（番号はAIに渡した順で、お客様の画面のどこにも出ていないため、どの資料か分からない）。
 * 名前の中に同じ番号の文字がある資料（「資料2.pdf」など）があるときは、名前を書いたのかもしれないので、そのままにする
 */
function nameSources(source: string, records: string[], docs: string[]): string {
  // 面談の記録などの題名に付けた（ ）の中は、AIへの断り書き。お客様の画面には出さない
  const short = (s: string) => s.replace(/（[\s\S]*$/, "");
  const titles = [...records.map(short), ...docs];
  const half = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const names = titles.map(half);
  // 文のはじめか区切りのすぐ後ろにあり、番号のあとも区切りになっている「資料2」「資料2・3」だけを直す（「営業資料 3ページ」「資料2件」などを、別の資料の名前に変えないように）
  const NO = /(?<=^|[、，,／/；;。「（(\n]\s*)資料([0-9０-９]+(?:・[0-9０-９]+)*)(?=$|[\s、，,／/；;。：:」（()）]|の)/g;
  return records.reduce((s, r) => s.split(r).join(short(r)), source).replace(NO, (m, nums: string) => {
    const keys = (half(nums).match(/[0-9]+/g) ?? []).map(Number);
    if (keys.some((n) => !titles[n - 1] || names.some((x) => x.includes(`資料${n}`)))) return m;
    return keys.map((n) => {
      const name = titles[n - 1].replace(/\s+/g, " ").trim();
      return `「${name.length > 40 ? `${q(name, 40)}…` : name}」`;
    }).join("・");
  });
}

/** B の問いの文面（メソッド資産。DBから）。読めなかったら失敗にする */
export async function loadBQuestions() {
  const entries = await Promise.all(PROFILE_ITEMS.filter((i) => i.group === "B").map(async (i) => [i.key, await loadFixedText(`step0_${i.key}`, true)] as const));
  return Object.fromEntries(entries) as Record<string, string>;
}

/** 資料から「御社の説明」の下書きを作る。partial：長さの上限のため、途中までしかAIに渡せなかった資料の名前 */
export async function draftProfile(companyId: string, companyName: string): Promise<{ items: DraftItem[]; skipped: string[]; errors: string[]; partial: string[]; docCount: number; materialCount: number }> {
  const [{ docs, skipped, errors }, intake, meetings, { data: comps, error: compsErr }] = await Promise.all([extractCompanyDocs(companyId), loadIntakeContext(companyId, companyName), loadMeetingContext(companyId),
    createAdminClient().from("competitors").select("name, product, website, is_reference").eq("company_id", companyId).order("created_at")]);
  if (compsErr) { console.error("profile.draft competitors", compsErr.code); throw new Error("競合の一覧を読み込めませんでした。少し待って、もう一度お試しください"); }
  // 適合診断の聞き取りも資料の一つとして渡す。書き起こしの枠を先に取り、残りを会社資料で埋める（合計12万字）
  const head: { title: string; kind: string; text: string }[] = [];
  if (intake.notes) head.push({ title: "適合診断の面談記録（ベレネッツが聞き取った要点）", kind: "diagnosis_memo", text: intake.notes });
  if (intake.transcript) head.push({ title: "適合診断の書き起こし（ベレネッツとお客様の両方が話している。お客様の発言だけを材料にする）", kind: "diagnosis_memo", text: intake.transcript });
  if (intake.memos) head.push({ title: "適合診断の面談メモ・資料（ベレネッツが「お客様に見せてよい」としたもの。お客様の発言・事実だけを材料にする）", kind: "diagnosis_memo", text: intake.memos });
  if (meetings) head.unshift({ title: "面談の記録（キックオフ・確認セッションなど。新しい順。お客様の発言・事実だけを材料にする。適合診断より新しい情報として優先）", kind: "meeting_record", text: meetings });
  const materialCount = head.length + docs.length; // 競合の一覧は数えない（競合の名前だけで、御社の説明の下書きを始めないため）
  // 同じ画面の「競合他社」にお客様が入れた会社も渡す（渡さないと「競合として名前が出るところ」が空で返り、もう一度書いていただくことになるため）
  if (materialCount && comps?.length) head.push({ title: "御社が登録した競合の一覧（「競合」はお客様が比べる相手で、「競合として名前が出るところ」の材料にする。「参考」はこうなりたい会社で、競合ではない。名前だけの一覧なので、これだけから相手の強み・弱みを推測しない）", kind: "competitors", text: comps.map((c) => `${c.is_reference ? "参考" : "競合"}：${c.name}${c.product ? `／${c.product}` : ""}${c.website ? `（${c.website}）` : ""}`).join("\n") });
  // 見出し・区切りの分（1件あたり題名＋40字）も見込んで、会社資料に使える長さを分け合う
  const over = (d: { title: string }) => d.title.length + 40;
  const limit = shareLimit(docs.map((d) => d.text.length), CORPUS_MAX - head.reduce((a, d) => a + d.text.length + over(d), 0) - docs.reduce((a, d) => a + over(d), 0));
  const partial = docs.filter((d) => d.cut || d.text.length > limit).map((d) => d.title);
  const all = [...head, ...docs.map((d) => ({ ...d, text: q(d.text, limit) }))];
  if (materialCount === 0) return { items: [], skipped, errors, partial, docCount: 0, materialCount: 0 };
  const bq = await loadBQuestions();
  const corpus = all.map((d, i) => `### 資料${i + 1}: ${d.title}（${d.kind}）\n${d.text}`).join("\n\n").slice(0, CORPUS_MAX);
  const itemList = PROFILE_ITEMS.filter((i) => !i.fixed)
    .map((i) => `- ${i.key} [${i.group}] ${i.label}${i.hint ? "（" + i.hint + "）" : ""}${i.group === "B" && bq[i.key] ? "：問い「" + bq[i.key] + "」" : ""}`)
    .join("\n");
  const user = `会社: ${companyName}
${targetRule(intake.target)}

次の項目について、資料から下書きを書く。「適合診断の面談記録」「書き起こし」は資料と同じ重さで使い、お客様が話した言葉を生かす。書き起こしのうち、ベレネッツ側の質問・説明は材料にしない。
A の項目は資料に書いてあることだけを、資料の言葉を生かして2〜4文で。書いていなければ draft は空文字。
B の項目は「御社に答えてもらう問い」。資料から読み取れる範囲で仮説を1〜2文、必ず tag は "hypothesis"。読み取れなければ空文字。
tag: 資料に明記＝"fact"／資料にあるが確認が要る（古い・曖昧）＝"verify"／推測＝"hypothesis"。
source: どの資料のどこか（資料の名前と、ページや見出し。「資料1」のような番号は、お客様には分からないので書かない。名前の後ろの（ ）の中も書かない）。空の項目は source も空。

項目:
${itemList}

資料:
${corpus}

JSONのみで返す: [{"key":"a1","draft":"...","tag":"fact","source":"会社案内 会社概要"}, ...]`;
  const text = await complete({ promptKey: "step0_summary", user, maxTokens: 8000 }); // 14項目を4文ずつ書いても途中で切れない長さ（切れると1項目も使えず、押し直しても同じになる）
  // 同じ項目を2回返したときは1つにまとめる（2つのまま保存すると、全項目の保存が失敗する）。先に出た文のあるほうを使う
  const byKey = new Map<string, DraftItem>();
  for (const x of arrayOrThrow(parseJson<DraftItem[]>(text), "profile_draft")) {
    if (!x || typeof x.key !== "string" || !PROFILE_ITEMS.some((i) => i.key === x.key && !i.fixed) || byKey.get(x.key)?.draft) continue;
    byKey.set(x.key, { key: x.key, draft: aiText(x.draft, MAX.profile), tag: ["fact", "verify", "hypothesis"].includes(x.tag) ? x.tag : "hypothesis", source: q(nameSources(aiText(x.source, 1000, "、"), head.map((d) => d.title), docs.map((d) => d.title)), 300) });
  }
  const items = [...byKey.values()];
  return { items, skipped, errors, partial, docCount: docs.length, materialCount };
}

/**
 * AI下書き用の会社コンテキスト。
 * 「御社の説明」（承認・直した項目を優先、無ければAI下書き）＋ B の回答 ＋ 資料テキストの冒頭（すべての資料で max.docs 字を分け合う）。
 * どれか1つでも読めなかったときは null（材料が無いものとしてAIに頼むと、どの会社でも言える下書きや、対象外の事業の話が書かれるため）。
 * 呼ぶ側は、AIに頼まずに知らせる（noteReadFailure）。
 */
export async function loadProfileContext(supabase: { from: SupabaseClient["from"] }, companyId: string, max = { docs: 6000, transcript: 6000, meetings: 8000 }): Promise<Record<string, string> | null> {
  if (!(await ensureDocTexts(companyId))) return null; // まだ文字を取り出していない資料は、先に取り出す
  const [{ data: items, error: itemsErr }, { data: docs, error: docsErr }, { data: sum, error: sumErr }, { data: cname, error: nameErr }, { data: comps, error: compsErr }] = await Promise.all([
    supabase.from("profile_items").select("key, draft, value, status, source").eq("company_id", companyId),
    supabase.from("company_documents").select("title, text_content").eq("company_id", companyId).not("text_content", "is", null).order("created_at"),
    supabase.from("company_profile_summary").select("q1_before").eq("company_id", companyId).maybeSingle(),
    supabase.from("companies").select("name").eq("id", companyId).maybeSingle(),
    supabase.from("competitors").select("name, product, website, is_reference").eq("company_id", companyId),
  ]);
  const readErr = itemsErr ?? docsErr ?? sumErr ?? nameErr ?? compsErr;
  if (readErr) { console.error("profile.context", readErr.code); return null; }
  const loaded = await Promise.all([loadIntakeContext(companyId, cname?.name ?? "", max.transcript), loadMeetingContext(companyId, max.meetings)]).catch(() => null); // 理由は読んだ側でログに残している
  if (!loaded) return null;
  const [intake, meetings] = loaded;
  const ctx: Record<string, string> = {};
  if (intake.target) ctx["対象（これ以外の事業・親会社の話は含めない）"] = intake.target;
  if (sum?.q1_before) ctx["一言で言うと"] = sum.q1_before;
  for (const it of items ?? []) {
    const def = PROFILE_ITEMS.find((d) => d.key === it.key);
    if (!def) continue;
    const text = ["approved", "fixed"].includes(it.status) ? it.value : it.status === "draft" ? it.draft : null;
    // 下書きのうち、御社（メンバー）が書いた文はAIの下書きと分ける
    if (text) ctx[def.label + (it.status === "draft" ? ((it as { source?: string | null }).source === "御社が書いた文" ? "（御社の修正案・未承認）" : "（AI下書き・未承認）") : "")] = text;
  }
  const docText = joinDocs((docs ?? []).filter((d) => d.text_content?.trim()).map((d) => ({ title: d.title ?? "", text: d.text_content as string })), max.docs);
  if (docText) ctx["資料の抜粋"] = docText;
  if (intake.notes) ctx["適合診断の面談記録（ベレネッツが聞き取った要点）"] = intake.notes.slice(0, 4000);
  if (intake.transcript) ctx["適合診断の書き起こし（抜粋。お客様の発言だけを材料にする）"] = intake.transcript;
  if (intake.memos) ctx["適合診断の面談メモ・資料（抜粋。お客様の発言・事実だけを材料にする）"] = intake.memos;
  if (comps?.length) ctx["競合（お客様が登録。比べられる相手。参考＝こうなりたい会社）"] = comps.map((c) => `${c.is_reference ? "参考：" : "競合："}${c.name}${c.product ? "／" + c.product : ""}${c.website ? "（" + c.website + "）" : ""}`).join("\n");
  if (meetings) ctx["面談の記録（キックオフ・確認セッションなど。新しい順。適合診断より新しい情報として優先）"] = meetings;
  return ctx;
}
