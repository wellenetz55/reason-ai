import "server-only";
import { nl, q } from "@/lib/limits";
import { complete, parseJson } from "@/server/ai/client";
import { contextText } from "@/server/ai/context";

/** AIの返答がJSONの配列として読めなければ失敗にする（途中で切れた返答を「0件成功」にしない） */
function arrayOrThrow<T>(v: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(v)) throw new Error(`${name}: AIの返答を読み取れませんでした`);
  return v;
}

export type RowForCheck = { id: string; value: string; experience: string | null; target: string | null; avoid?: string[] };
export type Diagnosis = { id: string; vague_score: number; issues: string[]; suggestion_value?: string; suggestion_experience?: string };

/**
 * 1回のAIへの依頼に入れる組の上限。
 * 30組を1回で頼むと、多くの組に言い直し案が付いたとき、返答が上限の長さ（maxTokens）で途中で切れて読み取れず、
 * 押し直しても同じ失敗になる。15組までに分けて頼む。
 */
const PER_CALL = 15;

/** 提供価値・体験価値の「ふわっと度」を点検し、言い直し案を出す（1回に最大30組。15組を超えたら分けて同時に頼む） */
export async function diagnoseRows(opts: { companyName: string; summary: Record<string, string>; rows: RowForCheck[] }): Promise<Diagnosis[]> {
  if (opts.rows.length === 0) return [];
  if (opts.rows.length > PER_CALL) {
    const n = Math.ceil(opts.rows.length / PER_CALL);
    const size = Math.ceil(opts.rows.length / n);
    const parts = Array.from({ length: n }, (_, i) => opts.rows.slice(i * size, (i + 1) * size)).filter((p) => p.length > 0);
    const done = await Promise.allSettled(parts.map((rows) => diagnoseRows({ ...opts, rows })));
    const ok = done.filter((d): d is PromiseFulfilledResult<Diagnosis[]> => d.status === "fulfilled");
    const ng = done.find((d): d is PromiseRejectedResult => d.status === "rejected");
    // 全部だめなら失敗として返す。一部だけ返ったときは、返った分を使う（返らなかった組は未レビューのまま残り、もう一度押すとレビューされる）
    if (ng && ok.length === 0) throw ng.reason;
    if (ng) console.error("diagnose: 一部の組のレビューが返りませんでした", ng.reason instanceof Error ? `${ng.reason.name}: ${ng.reason.message}`.slice(0, 500) : "");
    return ok.flatMap((d) => d.value);
  }
  const user = `会社: ${opts.companyName}
御社の説明・聞き取り・面談記録・競合（承認済みを優先）:
${contextText(opts.summary, 7000)}

次の提供価値・体験価値の組を点検する。
観点:
1. どの会社でも言える語だけで出来ていないか（高品質・安心・丁寧・寄り添う など）
2. 数字・固有名詞・比較対象・条件のどれかがあるか（「24時間以内」「○○資格者が」「他社比」「○○の場合でも」）
3. 提供価値が「〜できる」で終わり、主語が御社になっているか
4. 体験価値が機能の言い換えではなく、お客様の気持ち・状態の変化になっているか
5. 「御社は〔提供価値〕。だから、お客様は〔体験価値〕」と読んで飛躍が無いか

vague_score: 0=具体的 / 1=少しふわっと / 2=ふわっと / 3=どの会社でも言える
issues: 問題点を短い日本語で（最大3つ、無ければ空配列）
suggestion_value / suggestion_experience: vague_score が 1 以上のときだけ、言い直し案。サマリーに根拠が無い数字は書かず【要：実数】と置く。根拠が無い固有名詞は作らない。0 のときは省略。

組:
${opts.rows.map((r) => `- id:${r.id}\n  提供価値: ${q(r.value)}\n  体験価値: ${q(r.experience) || "（空）"}${r.target ? "\n  誰向け: " + q(r.target, 200) : ""}${r.avoid?.length ? "\n  前に出した言い直し案（これとは別の角度で、別の案を出す。同じ文を繰り返さない）: " + r.avoid.map((a) => q(a)).join(" ／ ") : ""}`).join("\n")}

JSONのみで返す: [{"id":"...","vague_score":2,"issues":["数字が無い"],"suggestion_value":"...","suggestion_experience":"..."}]`;
  const text = await complete({ promptKey: "vague_check", user, maxTokens: 6000 });
  // 形の崩れた項目を正す（issues が文字列などだと、画面で一覧にできず落ちるため）
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  // 点数は整数の列に入るので、"2" や 1.5 と返ってきても整数にそろえる。同じ組が2度返ってきたら、はじめの1つだけを使う
  // （どちらも、そのまままとめて保存すると、1組のために全部の組のレビュー結果が保存できなくなる）
  const seen = new Set<string>();
  // 0より大きく1未満は1にする（0は「AIが問題なしとした」印なので、言い直し案が消えるため）
  const score = (v: unknown) => { const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN; return n > 0 && n < 1 ? 1 : Math.round(n); };
  return arrayOrThrow(parseJson<Diagnosis[]>(text), "diagnose")
    .filter((d) => d && typeof d.id === "string" && !seen.has(d.id) && !!seen.add(d.id))
    .flatMap((d) => {
      const exp = str(d.suggestion_experience);
      // 体験価値だけの言い直し案が返ってきたとき：提供価値はいまの文のままの案としてそろえる。
      // 画面は提供価値の案の有無で見分けるので、そろえないと「案を出していません」と出て、編集欄の体験価値だけが断りなくAIの文に替わる
      const row = opts.rows.find((r) => r.id === d.id);
      const value = str(d.suggestion_value).trim() ? str(d.suggestion_value) : row && exp.trim() && nl(exp).trim() !== nl(row.experience).trim() ? row.value : "";
      const issues = Array.isArray(d.issues) ? d.issues.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 3) : [];
      // 点数が抜けている・数でないとき：0点（AIが「このままで通用する」とした印）にしない。指摘か言い直し案があれば「少しふわっと」として出し、
      // どちらも無ければ結果が返らなかった組として扱う（未レビューのまま残り、もう一度頼める）
      const n = score(d.vague_score);
      if (!Number.isFinite(n) && !issues.length && !value) return [];
      return [{ ...d, vague_score: Number.isFinite(n) ? n : 1, issues, suggestion_value: value, suggestion_experience: exp }];
    });
}
