import ExcelJS from "exceljs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MARKET_AXES, MARK_LABEL, marketTotal, nicheAnswered, operatorScoreVisible } from "@/lib/litmus";
import { STAGES } from "@/lib/stages";
import { FACETS } from "@/lib/facets";
import { PROFILE_ITEMS, OWN_SOURCE, itemTag } from "@/lib/profileItems";
import { STRENGTH_LABEL } from "@/lib/evidence";
import { q } from "@/lib/limits";

/**
 * 「これまでのデータ」をExcelに書き出す。
 * 指定ステップまでのシートを含める（STEP 3 なら 会社・提供価値・ブレーキ まで）。
 * 顧客ロールのクライアントで読むので、RLS により自社分だけが入る。method_* は一切触らない。
 */
const KIND = { distrust: "不信（本当かな）", unnecessary: "不要（必要ないかも）", unfit: "不適（合わないかも）", nourgent: "不急（今じゃなくても）" } as Record<string, string>;
const TAG = { fact: "事実", verify: "要確認", hypothesis: "仮説" } as Record<string, string>;
const STATUS = { active: "有効", merged: "統合済", dropped: "却下", held: "保留", separate: "別立て" } as Record<string, string>;
const EV = { named_voice: "実名の声", public_voice: "公開レビュー", third_party: "第三者評価", own_fact: "自社の事実" } as Record<string, string>;
/** answered：御社が答えを保存したか。「わからない」は null で保存されるので、答えていない組の空欄と分ける */
const yn = (v: boolean | null | undefined, answered: boolean) => (v === true ? "はい" : v === false ? "いいえ" : answered ? "わからない" : "");
/** 読めなかったときは例外にする。空の一覧として続けると、書いた組や答えが抜けたシートを、正しいものとして渡してしまうため（route.ts が知らせる） */
const read = <T,>(name: string, r: { data: T; error: { code?: string } | null }): T => {
  if (r.error) throw new Error(`export ${name} select failed: ${r.error.code}`);
  return r.data;
};
const facetLabel = (k: string | null) => FACETS.find((f) => f.key === k)?.label ?? k ?? "";

export async function buildExport(supabase: SupabaseClient, companyId: string, companyName: string, status: string, upToKey: string) {
  const upTo = Math.max(0, STAGES.findIndex((s) => s.key === upToKey));
  const has = (key: string) => STAGES.findIndex((s) => s.key === key) <= upTo;

  const wb = new ExcelJS.Workbook();
  wb.creator = "選ばれる理由AI";
  const stamp = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" }).format(new Date());

  // ページの下の欄では「&」が書式の記号（&B＝太字、&D＝今日の日付 など）になる。社名の「&」は「&&」と書いて、そのまま印刷させる（この欄は255字まで）
  const footerName = q(companyName, 100).replace(/&/g, "&&");
  const addSheet = (name: string, cols: { header: string; key: string; width?: number }[], rows: Record<string, unknown>[]) => {
    const ws = wb.addWorksheet(name, { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 24 }));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE9ECF5" } };
    rows.forEach((r) => ws.addRow(r));
    ws.eachRow((row) => { row.alignment = { vertical: "top", wrapText: true }; });
    ws.headerFooter.oddFooter = `&L${footerName}　提供価値シート&C&P / &N&R${stamp} 出力`;
    return ws;
  };

  // 表紙
  const cover = wb.addWorksheet("表紙");
  cover.columns = [{ width: 18 }, { width: 70 }];
  cover.addRows([
    ["会社", companyName],
    ["出力日時", stamp],
    ["含まれる範囲", STAGES.slice(0, upTo + 1).map((s) => `${s.step} ${s.label}`).join(" / ")],
    ["", ""],
    ["この資料について", "選ばれる理由AI（運営：株式会社ベレネッツ）で作成途中の提供価値シートです。仮説の行は「仮説」と印がついています。社外への配布はお控えください。"],
  ]);
  cover.getColumn(1).font = { bold: true };
  cover.eachRow((row) => { row.alignment = { vertical: "top", wrapText: true }; });

  // STEP 0 会社（御社の説明: 承認・直した項目を優先。B の回答も）
  if (has("step0")) {
    const [itemsRes, sumRes, compsRes] = await Promise.all([
      supabase.from("profile_items").select("key, draft, value, status, tag, source").eq("company_id", companyId),
      supabase.from("company_profile_summary").select("q1_before, q1_after").eq("company_id", companyId).maybeSingle(),
      supabase.from("competitors").select("name, product, website, is_reference").eq("company_id", companyId).order("is_reference").order("created_at"),
    ]);
    const items = read("profile_items", itemsRes), sum = read("company_profile_summary", sumRes), comps = read("competitors", compsRes);
    const STATUS_I: Record<string, string> = { empty: "未記入", draft: "AIの下書き", approved: "承認済み", fixed: "直して確定", held: "保留" };
    const byKey = new Map((items ?? []).map((i) => [i.key, i]));
    const rows = PROFILE_ITEMS.map((d) => {
      const it = byKey.get(d.key);
      const text = d.fixed ? (sum?.q1_after ?? sum?.q1_before ?? "") : (["approved", "fixed"].includes(it?.status ?? "") ? it?.value : it?.status === "held" ? (it?.value ?? it?.draft) : it?.draft) ?? "";
      return { group: d.group === "A" ? "資料から" : "御社に聞く", item: d.label, value: text, status: d.fixed ? (text ? "適合診断の記録" : "") : it?.status === "draft" && it.source === OWN_SOURCE ? (d.group === "A" ? "御社の修正案（承認待ち）" : "御社の回答（承認待ち）") : STATUS_I[it?.status ?? "empty"], tag: d.fixed ? "" : text ? TAG[itemTag(it)] ?? "" : "", /* 画面と同じ印 */ source: it?.source ?? "" };
    });
    addSheet("0 会社", [{ header: "区分", key: "group", width: 10 }, { header: "項目", key: "item", width: 26 }, { header: "内容", key: "value", width: 80 }, { header: "状態", key: "status", width: 14 }, { header: "根拠", key: "tag", width: 8 }, { header: "出所", key: "source", width: 24 }], rows);
    if (comps?.length) addSheet("0 競合", [{ header: "競合", key: "name", width: 30 }, { header: "商品・サービス名", key: "product", width: 30 }, { header: "Web", key: "website", width: 40 }, { header: "参考", key: "ref", width: 8 }], comps.map((c) => ({ name: c.name, product: c.product, website: c.website, ref: c.is_reference ? "○" : "" })));
  }

  // STEP 1〜2 提供価値
  const rows = read("sheet_rows", await supabase.from("sheet_rows").select("*").eq("company_id", companyId).order("seq"));
  const byId = new Map((rows ?? []).map((r) => [r.id, r]));
  // STEP 3・4・6・7 の表には、あとで却下・保留にした組の分も入る。使っている組と見分けられるように、組の状態を添える
  const ROW_STATUS = { header: "組の状態", key: "rstatus", width: 10 };
  const rowStatus = (id: string) => { const s = byId.get(id)?.status; return s ? (STATUS[s] ?? s) : ""; };
  const seqOf = (id: string) => byId.get(id)?.seq ?? 0;
  if (has("diverge")) {
    const cols = [
      { header: "No", key: "seq", width: 6 }, { header: "面", key: "facet", width: 14 }, { header: "周", key: "round", width: 5 },
      { header: "提供価値（御社は〜できる）", key: "raw", width: 44 }, { header: "体験価値（だから、お客様は〜と感じられる）", key: "exp1", width: 44 }, { header: "誰向け", key: "target", width: 16 },
    ];
    if (has("merge")) {
      // 統合・最終案・順位は機能が準備中のあいだ空なので、値がある場合だけ列を出す
      const any = (k: "value_merged" | "value_final" | "rank") => (rows ?? []).some((r) => r[k] != null && r[k] !== "");
      if (any("value_merged")) cols.push({ header: "統合後", key: "merged", width: 40 });
      if (any("value_final")) cols.push({ header: "最終案", key: "final", width: 40 });
      cols.push({ header: "一言で", key: "one", width: 30 }, { header: "状態", key: "status", width: 12 });
      if (any("rank")) cols.push({ header: "順位", key: "rank", width: 6 });
    } else cols.push({ header: "状態", key: "status", width: 12 }); // STEP 1 だけの書き出しでも、保留・却下の組が使っている組と見分けられるように
    // 画面の一覧と同じ印（AIの下書き・仮説）。表紙の「仮説の行は印がついています」に当たる列。印の文（AIが書いた出どころ）そのものは出さない
    cols.push({ header: "印", key: "mark", width: 22 });
    const mark = (r: { created_by?: string | null; target_tag?: string | null }) => [
      r.created_by === "ai" ? "AIの下書き" : "",
      r.target_tag === "仮説（体験価値はAI下書き）" ? "体験価値はAIの下書き" : r.target_tag?.includes("仮説") ? "仮説" : "",
    ].filter(Boolean).join("・");
    addSheet(has("merge") ? "1-2 提供価値" : "1 提供価値", cols, (rows ?? []).map((r) => ({
      seq: r.seq, facet: facetLabel(r.facet), round: r.round, raw: r.value_raw, exp1: r.experience_value_v1, target: r.target,
      merged: r.value_merged, final: r.value_final, one: r.one_liner, status: STATUS[r.status] ?? r.status, rank: r.rank, mark: mark(r),
    })));
  }

  // STEP 3〜4 ブレーキ
  if (has("brakes")) {
    const brakes = read("brakes", await supabase.from("brakes").select("*, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId).eq("status", "active").order("created_at").order("id"));
    // 並びを決めないと、直したブレーキほど後ろへ回り、同じ組の4つの不が表のあちこちに散る。画面と同じ、組の番号 → 種類 → 書いた順にする（まとめて入れた分は時刻が同じなので、id で毎回同じ順にする）
    const kinds = Object.keys(KIND);
    brakes?.sort((a, b) => seqOf(a.row_id) - seqOf(b.row_id) || kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
    const cols = [{ header: "行No", key: "seq", width: 6 }, { header: "提供価値", key: "raw", width: 36 }, ROW_STATUS, { header: "種類", key: "kind", width: 18 }, { header: "お客様の言葉（ブレーキ）", key: "words", width: 40 }, { header: "ブレーキの確かさ", key: "wtag", width: 10 }];
    if (has("counter")) cols.push({ header: "先回りの答え", key: "counter", width: 44 }, { header: "なぜなら", key: "because", width: 36 }, { header: "答えの確かさ", key: "tag", width: 10 });
    if (brakes?.length) addSheet(has("counter") ? "3-4 ブレーキ" : "3 ブレーキ", cols, (brakes ?? []).map((b) => ({
      seq: byId.get(b.row_id)?.seq, raw: byId.get(b.row_id)?.value_final ?? byId.get(b.row_id)?.value_raw, rstatus: rowStatus(b.row_id),
      kind: KIND[b.kind] ?? b.kind, words: b.customer_words, wtag: TAG[b.evidence_tag] ?? "",
      // 答えの印は、答えがあるときだけ（列の既定値「仮説」を、答えの無いブレーキに出さない）
      counter: b.counter_message, because: b.because, tag: b.counter_message ? (TAG[b.because_tag] ?? "") : "",
    })));
  }

  // STEP 5 体験価値を磨く（使っている組だけ。順位があれば順位の順）
  if (has("trust")) {
    const active = (rows ?? []).filter((r) => r.status === "active" && r.value_raw)
      .sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999) || a.seq - b.seq);
    if (active.length) addSheet("5 体験価値を磨く", [
      { header: "No", key: "seq", width: 6 }, ...(active.some((r) => r.rank != null) ? [{ header: "順位", key: "rank", width: 6 }] : []),
      { header: "提供価値（御社は〜できる）", key: "raw", width: 40 }, { header: "体験価値（だから、お客様は〜と感じられる）", key: "exp", width: 44 },
      { header: "なぜなら（根拠）", key: "because", width: 44 }, { header: "根拠タグ", key: "btag", width: 8 }, { header: "当社しか", key: "onlyus", width: 8 }, { header: "根拠の種類", key: "axis", width: 14 },
    ], active.map((r) => ({
      seq: r.seq, rank: r.rank, raw: r.value_final ?? r.value_raw, exp: r.experience_value ?? r.experience_value_v1,
      because: r.because_phrase, btag: r.because_phrase ? (TAG[r.because_tag] ?? "") : "", onlyus: r.because_only_us ? "○" : "",
      axis: ({ systematic: "体系的", perceived: "知覚される", created: "生み出された" } as Record<string, string>)[r.trust_axis] ?? r.trust_axis,
    })));
  }

  // STEP 6 選ばれる理由を見極める
  if (has("litmus")) {
    const [lnRes, lmRes] = await Promise.all([
      supabase.from("litmus_niche").select("*, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
      supabase.from("litmus_market").select("row_id, scored_by, common_sense, investment, strength_asset, feasibility, beat_competitor, internal_passion, brand_purpose_fit, magnitude_text, magnitude_score, zougenjofu, total, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId),
    ]);
    const ln = read("litmus_niche", lnRes), lm = read("litmus_market", lmRes);
    // 御社の自己評価（scored_by=customer）を出す。AIの仮判定は出さない。ベレネッツの点数は見える状態（確認セッション②のあと）のときだけ合計を添える
    const m = new Map((lm ?? []).filter((x) => x.scored_by === "customer").map((x) => [x.row_id, x]));
    // お客様の権限では DB が止めるが、ベレネッツの閲覧モードでは全部読めるので、ここでも状態で止める（そのファイルを渡すと、確認②の前に点数が伝わるため）
    const op = new Map((operatorScoreVisible(status) ? lm ?? [] : []).filter((x) => x.scored_by === "operator").map((x) => [x.row_id, x]));
    const ids = new Set([...(ln ?? []).map((x) => x.row_id), ...m.keys(), ...op.keys()]);
    const mk = (v: unknown) => (v === null || v === undefined || v === "" ? "" : (MARK_LABEL[Number(v)] ?? ""));
    if (ids.size) addSheet("6 選ばれる理由を見極める", [
      { header: "行No", key: "seq", width: 6 }, { header: "提供価値", key: "raw", width: 36 }, ROW_STATUS,
      { header: "痛みは切実か", key: "q1", width: 12 }, { header: "探しているか", key: "q2", width: 12 },
      ...MARKET_AXES.map((a) => ({ header: a.label, key: a.key, width: 10 })),
      { header: "大きさ", key: "mag", width: 30 }, { header: "手の入れ方", key: "adj", width: 30 }, { header: "御社の合計", key: "total", width: 8 },
      ...(op.size ? [{ header: "ベレネッツの合計", key: "op", width: 10 }] : []),
    ], [...ids].map((id) => { const n = (ln ?? []).find((x) => x.row_id === id); const s = m.get(id); return {
      seq: byId.get(id)?.seq, raw: byId.get(id)?.value_final ?? byId.get(id)?.value_raw, rstatus: rowStatus(id), q1: yn(n?.q1_pain_urgency, nicheAnswered(n)), q2: yn(n?.q2_actively_seeking, nicheAnswered(n)),
      ...Object.fromEntries(MARKET_AXES.map((a) => [a.key, mk(s?.[a.key])])),
      mag: s?.magnitude_text, adj: s?.zougenjofu, total: s ? marketTotal(s).total : "", op: marketTotal(op.get(id) ?? {}).filled > 0 ? op.get(id)?.total ?? "" : "", // 点の入っていない組（文や仮順位だけ）は0点と出さず空に
    }; }).sort((x, y) => (Number(x.seq) || 0) - (Number(y.seq) || 0)));
  }

  // STEP 7 証拠
  if (has("evidence")) {
    const ev = read("evidences", await supabase.from("evidences").select("*, sheet_rows!inner(company_id)").eq("sheet_rows.company_id", companyId).eq("status", "adopted").order("created_at").order("id")); // AIの候補（未採用）は出さない
    ev?.sort((a, b) => seqOf(a.row_id) - seqOf(b.row_id)); // 組の番号 → 足した順
    if (ev?.length) addSheet("7 証拠", [{ header: "行No", key: "seq", width: 6 }, { header: "提供価値", key: "raw", width: 36 }, ROW_STATUS, { header: "何の証拠か", key: "what", width: 24 }, { header: "内容", key: "content", width: 50 }, { header: "種類", key: "kind", width: 14 }, { header: "出どころ", key: "source", width: 24 }, { header: "強さ", key: "strength", width: 8 }],
      (ev ?? []).map((e) => ({ seq: byId.get(e.row_id)?.seq, raw: byId.get(e.row_id)?.value_final ?? byId.get(e.row_id)?.value_raw, rstatus: rowStatus(e.row_id), what: e.what, content: e.content, kind: EV[e.kind] ?? e.kind, source: e.source, strength: STRENGTH_LABEL[e.strength] ?? e.strength })));
  }

  // FINAL 展開（顧客向けビューのみ。techniques_json は含めない）
  if (has("deploy")) {
    const dep = read("deployments_customer", await supabase.from("deployments_customer").select("*").eq("company_id", companyId));
    if (dep?.length) addSheet("F 展開", Object.keys(dep[0]).filter((k) => !["id", "company_id"].includes(k)).map((k) => ({ header: k, key: k, width: 30 })), dep as Record<string, unknown>[]);
  }

  return wb.xlsx.writeBuffer();
}
