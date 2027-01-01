/**
 * 見出し「御社は」「だから、お客様は」のすぐ後ろに文を出すとき用：文が同じ主語で始まっていれば外す
 * （「当社は、…できる」と書くと「御社は 当社は、…」、「お客様は…」と書くと「だから、お客様は お客様は…」と二重に出るため）。
 * 保存した文は変えない。外すと何も残らないときは、そのまま出す。
 */
/** 主語のあとの「は」が、助詞ではなく次の言葉の頭のとき（お客様はじめ・はじまって・はっきり・はがき・はるか・はやく）は外さない */
const WA = "は(?!じ[めま]|っ|がき|るか|や[いく])[\\s、，,：:]*";
const OWN = new RegExp(`^\\s*(?:御社|当社|弊社|自社|わが社|我が社|私たち|私ども)${WA}`);
const CUSTOMER = new RegExp(`^\\s*(?:だから[\\s、，,]*)?(?:お客様|お客さま|お客さん|顧客)${WA}`);

export const valueBody = (s: string | null | undefined): string => {
  const t = s ?? "";
  return t.replace(OWN, "") || t;
};
/** 「」で囲んで出す文（お客様の心の声）用：文の全体がもう1組のカギ括弧で囲まれていれば外す（「「…」」と二重に出るため）。文の中のカギ括弧は残す。保存した文は変えない */
export const quoteBody = (s: string | null | undefined): string => {
  const t = s ?? "";
  return /^\s*「([^「」]*[^「」\s][^「」]*)」\s*$/.exec(t)?.[1] ?? t;
};
export const experienceBody = (s: string | null | undefined): string => {
  const t = s ?? "";
  return t.replace(CUSTOMER, "") || t;
};
