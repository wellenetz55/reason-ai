import { becauseBody } from "./because";

/** STEP 7 の証拠の種類。強い順（実名の声 → 公開の声 → 第三者の数字・認定 → 自社の事実） */
export const EVIDENCE_KINDS = [
  { key: "named_voice", label: "お客様の実名の声（許諾あり）", short: "実名の声", strength: "strong" },
  { key: "public_voice", label: "公開されているお客様の声", short: "公開の声", strength: "mid" },
  { key: "third_party", label: "第三者の数字・認定", short: "第三者", strength: "mid" },
  { key: "own_fact", label: "自社の事実", short: "自社の事実", strength: "weak" },
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]["key"];
export const KIND_SET = new Set<string>(EVIDENCE_KINDS.map((k) => k.key));
export const KIND_SHORT: Record<string, string> = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k.key, k.short]));
export const STRENGTH_OF: Record<string, string> = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k.key, k.strength]));
export const STRENGTH_LABEL: Record<string, string> = { strong: "強", mid: "中", weak: "弱" };

/** 裏づける主張の参照：'row'＝STEP 5 の「なぜなら」、'brake:<id>'＝STEP 4 の⑥ */
export const CLAIM_RE = /^(row|brake:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** 文の短い指紋（同じ文なら同じ値） */
export function fingerprint(text: string): string {
  let h = 5381;
  for (const ch of text) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}
/**
 * 証拠に保存する「どの主張か」：'row#<指紋>' ／ 'brake:<id>#<指紋>'。
 * 主張の文を書き直すと指紋が変わり、前の文につけた証拠は新しい文の証拠として数えない
 */
export const claimKey = (ref: string, text: string) => `${ref}#${fingerprint(text)}`;
export const claimRefOf = (key: string | null) => (key ? key.split("#")[0] : null);

/** 組の「裏づけたい主張」を作る（画面とAIの対象で同じものを使う）。STEP 5 のなぜなら＋STEP 4 の⑤⑥（答えか根拠のどちらかがあれば） */
/** text は証拠の指紋の元なので、形を変えない（変えると、前につけた証拠が「書き直す前の文」への証拠になる）。画面に出すのは show */
export type Claim = { ref: string; label: string; text: string; show: string; tag: string; brakeWords?: string };
export function buildClaims(
  row: { because_phrase: string | null; because_tag?: string | null },
  brakes: { id: string; customer_words?: string | null; counter_message: string | null; because: string | null; because_tag?: string | null }[],
): Claim[] {
  return [
    ...(row.because_phrase?.trim() ? [{ ref: "row", label: "なぜなら（STEP 5）", text: row.because_phrase, show: becauseBody(row.because_phrase), tag: row.because_tag ?? "hypothesis" }] : []),
    ...brakes.filter((b) => b.counter_message?.trim() || b.because?.trim()).map((b) => ({
      ref: `brake:${b.id}`, label: "ブレーキへの答え（STEP 4）",
      text: [b.counter_message?.trim(), b.because?.trim() ? `なぜなら ${b.because.trim()}` : ""].filter(Boolean).join("　"),
      show: [b.counter_message?.trim(), b.because?.trim() ? `なぜなら ${becauseBody(b.because.trim())}` : ""].filter(Boolean).join("　"),
      tag: b.because_tag ?? "hypothesis", brakeWords: b.customer_words ?? "",
    })),
  ];
}

/** 探し方の版。材料の渡し方を広げたら上げる（前の版で「見つからなかった」組を、もう一度探せるようにする） */
const SEARCH_VER = 2;
/** AIが一度探した組の印：組のidと、そのときの主張の中身から作る（主張を書き直したら、もう一度探せる） */
export function triedKey(rowId: string, claims: { text: string }[]): string {
  return `v${SEARCH_VER}:${rowId}:${fingerprint(claims.map((c) => c.text).join("\u0001"))}`;
}
