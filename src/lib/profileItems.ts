/**
 * STEP 0「御社の説明」の項目。
 * A = 資料から AI が埋める（項目名は一般的なのでここに置く）
 * B = 御社に答えてもらう問い。問いの文面はベレネッツのメソッドなので DB（method_fixed_texts: step0_b11 …）から読む
 */
export type ProfileItemDef = { key: string; group: "A" | "B"; label: string; /** AIへの指示と、画面の案内の両方に使う */ hint?: string; /** 画面の案内だけに使う（hint がAI向けの言い方のとき、代わりに出す） */ guide?: string; fixed?: boolean };

export const PROFILE_ITEMS: ProfileItemDef[] = [
  { key: "a1", group: "A", label: "事業内容", hint: "何を、誰に売っているか" },
  { key: "a2", group: "A", label: "主なお客様と、契約顧客の特徴", hint: "業種・規模・立場・共通点" },
  { key: "a3", group: "A", label: "自社で「強み」と言っていること", hint: "資料の言葉のまま", guide: "資料やWebサイトで使っている言葉のままで構いません" },
  { key: "a4", group: "A", label: "実績・賞・資格など自慢できるもの" },
  { key: "a5", group: "A", label: "品質・技術で自慢できるもの" },
  { key: "a6", group: "A", label: "数字で自慢できるもの", hint: "率・数量・スピード・無料サービス（顧客数、生産量、在庫点数など）" },
  { key: "a7", group: "A", label: "契約後の評価・喜ばれ方", hint: "実際の顧客の声を資料から抜き出す。出所のないものは書かない", guide: "お客様から実際に言われた言葉。誰の声か、どこに書いてあるかも分かると役に立ちます" },
  { key: "a8", group: "A", label: "競合として名前が出るところ" },
  { key: "a9", group: "A", label: "創業の経緯・大事にしていること" },
  { key: "a10", group: "A", label: "一言で言うと", hint: "適合診断でお聞きした言葉。ここでは変えません", fixed: true },
  { key: "b11", group: "B", label: "弱み" },
  { key: "b12", group: "B", label: "「なくてはならない」特徴" },
  { key: "b13", group: "B", label: "付き合いたくない顧客" },
  { key: "b14", group: "B", label: "ライバルの弱み" },
  { key: "b15", group: "B", label: "真似できないもの" },
];

export const STATUS_LABEL_ITEM: Record<string, string> = { empty: "未記入", draft: "AIの下書き", approved: "承認済み", fixed: "直して確定", held: "保留" };

/** STEP 0 の印：御社（メンバーを含む）が書いた文。AIの作り直しの対象にしない */
export const OWN_SOURCE = "御社が書いた文";

/**
 * 1つの項目の「いま画面に出ている文」（text）と「担当者の承認を待つメンバーの修正案」（pending）。
 * 「直す」を開いたときといまを、画面とサーバで同じ見方で比べるため。御社に聞く問い（B）のAIの仮説は、参考として出しているだけなので数えない
 */
export function itemNow(def: ProfileItemDef, it: { draft: string | null; value: string | null; source: string | null } | null | undefined): { text: string; pending: string } {
  const draft = it?.draft ?? "", value = it?.value ?? "";
  if (value) return { text: value, pending: draft !== value ? draft : "" };
  return { text: def.group === "B" && it?.source !== OWN_SOURCE ? "" : draft, pending: "" };
}

/**
 * 項目に付ける根拠の印（事実・要確認・仮説）。御社が書いた文は、確定していれば「事実」、承認を待つあいだは印なし（""）。
 * 保存されている tag は、前にあったAIの下書きに付いた印なので、御社の文には使わない（使うと、御社が書いて承認した文に「仮説」と出る）
 */
export function itemTag(it: { value: string | null; status: string; tag: string | null; source: string | null } | null | undefined): string {
  if (it?.status === "fixed") return "fact";
  if (it?.source === OWN_SOURCE) return it.value ? "fact" : "";
  return it?.tag ?? "hypothesis";
}
