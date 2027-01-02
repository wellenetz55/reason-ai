/** STEP 6 の評価の段階（◎○△×）。DBには 3/2/1/0 で保存する */
export const MARKS = [
  { v: 3, label: "◎" },
  { v: 2, label: "○" },
  { v: 1, label: "△" },
  { v: 0, label: "×" },
] as const;
export const MARK_LABEL: Record<number, string> = { 3: "◎", 2: "○", 1: "△", 0: "×" };

/** ニッチの2問（はい／いいえ／わからない） */
export const NICHE_QUESTIONS = [
  { key: "q1", col: "q1_pain_urgency", ai: "ai_q1", text: "見込み客は、この悩みに苦痛と緊急性を感じていますか（あるいは、理屈を超えた情熱を持っていますか）" },
  { key: "q2", col: "q2_actively_seeking", ai: "ai_q2", text: "見込み客は、自分から進んで解決策を探していますか" },
] as const;

/** 市場フィットの軸（◎○△×）。common_sense は text 列に "3"〜"0" で入れる */
export const MARKET_AXES = [
  { key: "common_sense", label: "業界の常識・非常識", hint: "業界の常識をくつがえす（非常識な）ほど、覚えてもらいやすい" },
  { key: "investment", label: "投資価値", hint: "お金・時間をかけて伸ばす価値があるか" },
  { key: "strength_asset", label: "強み・資産", hint: "御社がすでに持っている強みや資産で裏づけられるか" },
  { key: "feasibility", label: "実現可能性", hint: "約束どおりに、いつでも実行できるか" },
  { key: "beat_competitor", label: "競合に勝てそうか", hint: "比べられる相手より、はっきり上と言えるか" },
  { key: "internal_passion", label: "社内の熱意", hint: "社内の人が本気で語れる・続けたいと思えるか" },
  { key: "brand_purpose_fit", label: "ブランドの目的と合っているか", hint: "御社がこの8週間で目指す姿に沿っているか" },
] as const;
export type AxisKey = (typeof MARKET_AXES)[number]["key"];

/** ◎○△× の合計（未入力は数えない）と、入力済みの軸数 */
export function marketTotal(r: Partial<Record<AxisKey, number | string | null>>): { total: number; filled: number } {
  let total = 0, filled = 0;
  for (const a of MARKET_AXES) {
    const v = r[a.key];
    if (v === null || v === undefined || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) { total += n; filled++; }
  }
  return { total, filled };
}

/** 2問に御社が答えたか。「わからない」は null で保存されるので、値ではなく「御社が保存したか」（judged_by）で見る */
export function nicheAnswered(n: { judged_by?: string | null } | null | undefined): boolean {
  return n?.judged_by === "customer";
}

/** 市場の自己評価が済んだか：7軸すべてに ◎○△× が入っている（「—」が残っていれば未） */
export function marketScored(m: Partial<Record<AxisKey, number | string | null>> | null | undefined): boolean {
  return !!m && marketTotal(m).filled === MARKET_AXES.length;
}

/** ベレネッツの点数をお客様に見せてよい状態か（確認セッション②のあと。DB の権限 cu_lm_sel と同じ並び） */
export const operatorScoreVisible = (status: string): boolean => ["week6_8", "extended", "grace", "advisor", "locked"].includes(status);

/** ベレネッツの採点（litmus_market の operator の行）を、画面の欄の文にしたもの。開いたときといまを、画面とサーバで同じ見方で比べるため */
export function opNow(o: Record<string, unknown> | null | undefined): Record<string, string> {
  const keys = [...MARKET_AXES.map((a) => a.key), "magnitude_score", "kaiten_step", "rank", "zougenjofu", "magnitude_text"];
  return Object.fromEntries(keys.map((k) => [k, String(o?.[k] ?? "")]));
}

/** 仮順位の入った組と順位を1つの文にしたもの。「確定する」を押した画面に出ていた仮順位と、いまの仮順位を比べるため */
export const rankKey = (ranks: [string, number][]): string => ranks.map(([id, n]) => `${id}:${n}`).sort().join(",");
