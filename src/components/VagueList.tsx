"use client";
import { valueBody, experienceBody } from "@/lib/subject";
import { useState } from "react";
import { useEdits } from "@/lib/useEdits";
import { findVague, vagueSplit, hasConcrete, findBlank } from "@/lib/vague";
import { resolveDiagnosisWithResult, redraftDiagnosis, reopenDiagnosis, restoreDiagnosis } from "@/app/(app)/sheet/merge/actions";
import { decodeVague, type VagueEntry } from "@/lib/history";
import { SealReason, SealBadge } from "@/components/SealReason";
import { ResultForm, LostText, keepLostText, showResultNotice, showDoneNotice } from "@/components/ResultForm";
import { MAX, cut, nl } from "@/lib/limits";
import { Blanks } from "@/components/Blanks";
import { callAction } from "@/lib/callAction";
import { GrowText } from "@/components/GrowText";

/** AIのふわっと度（1〜3）の言葉。0 は印なし */
const VAGUE_LABEL: Record<number, string> = { 1: "少しふわっとしている", 2: "ふわっとしている", 3: "どの会社でも言える言葉" };

/** 言い直し案の下の選択肢ボタン（罫線で囲って目立たせる） */
const OPT = "rounded-[var(--radius)] border px-3 py-1.5 text-[13px] font-medium transition-colors";

type Row = { id: string; seq: number; value_raw: string | null; experience_value_v1: string | null; experience_value?: string | null; sealed?: string | null; /** 提供価値が封の対象か（体験価値だけが封の組もある） */ valueSealed?: boolean; created_by?: string | null; target_tag?: string | null };
type Diag = { row_id: string; vague_score: number; issues: string[]; suggestion_value: string | null; suggestion_experience: string | null; resolved: string | null; checked_at: string; redraft_history?: unknown[] | null; /** AIのレビューのあとで文が直された（指摘・点数・案は、直す前の文へのもの） */ edited?: boolean };

/** AIが下書きし、御社がまだ承認・決定していない文か（all＝組ごと、exp＝体験価値だけ） */
const aiDraft = (r: Row) => r.created_by === "ai" ? "all" : r.target_tag === "仮説（体験価値はAI下書き）" ? "exp" : null;

/** いま見ている文。サーバで、別の画面で変わっていないかを確かめる（見ていない文を決めない・上書きしない） */
const Base = ({ r }: { r: Row }) => <><input type="hidden" name="base_v" value={r.value_raw ?? ""} /><input type="hidden" name="base_e" value={r.experience_value_v1 ?? ""} /></>;

function Mark({ text }: { text: string | null }) {
  if (!text) return null;
  const words = findVague(text);
  if (words.length === 0) return <>{text}</>;
  return <>{text.split(vagueSplit(words)).map((p, i) => (words.includes(p) ? <mark key={i} className="bg-hypo/20 text-ink rounded-sm px-0.5">{p}</mark> : <span key={i}>{p}</span>))}</>;
}

/** 体験価値が空のままの行か（提供価値だけでは「組」に数えない） */
const noExp = (r: Row) => !r.experience_value_v1?.trim();
/** 体験価値が空の行が、このまま決めても組の数に入らないことと、書ける場所（STEP 1）を知らせる */
const NoExpNote = () => <span className="block text-[12px] text-warm mt-0.5">体験価値（だから、お客様は…）が空です。空のままでは、組の数に入りません。<span data-edit>STEP 1 の一覧にあるこの組の「直す」から書けます。</span></span>;

/** 決めた・外したあとに画面の下へ出す文（組が一覧から消え、次の組が同じ場所に入るため、何が起きたか分かるように番号で言う） */
const DONE = {
  accept: (n: number) => `No.${n} を決めました。下の「決めた組」に移しました（そこから見直せます）。`,
  keep: (n: number) => `No.${n} を、いまの文のまま決めました。下の「決めた組」に移しました（そこから見直せます）。`,
  hold: (n: number) => `No.${n} を保留にしました。STEP 1 の一覧に「保留」として残っています。`,
  drop: (n: number) => `No.${n} を却下しました。下の「却下した組」に移しました（そこから戻せます）。`,
  reopen: (n: number) => `No.${n} を、まだ決めていない状態に戻しました。`,
};

type Now = { v: string; e: string };

/** 「一部自社で直す」の欄。中身は state で持つ（保存できなかったときも書いた文が残るように。組ごとに持つので、別の組の欄を開いても消えない） */
function EditFields({ r, initial, rev, now }: { r: Row; /** 開いたときに入れておく文（AIの案か、いまの文） */ initial: Now; /** 保存に失敗するたびに変わる数 */ rev: number; /** 開いているあいだに変わっていた、いまの文 */ now?: Now }) {
  const [draft, setDraft] = useState(initial);
  const [base, setBase] = useState<Now>({ v: r.value_raw ?? "", e: r.experience_value_v1 ?? "" }); // 開いたときの、組の文
  const [seen, setSeen] = useState(rev);
  // 変わっていて保存されなかったとき：元の文のままだった欄だけ、いまの文に入れ替える（書いた文は残す）
  if (rev !== seen) {
    setSeen(rev);
    if (now) { setDraft({ v: nl(draft.v) === nl(base.v) ? now.v : draft.v, e: nl(draft.e) === nl(base.e) ? now.e : draft.e }); setBase(now); }
  }
  return (
    <>
      <input type="hidden" name="base_v" value={base.v} /><input type="hidden" name="base_e" value={base.e} />
      <LostText rev={rev} text={`御社は ${draft.v}${draft.e.trim() ? `　だから、お客様は ${draft.e}` : ""}`} />
      <p className="text-[11px] text-ink-3 mt-1">御社は</p>
      <GrowText multiline name="after" data-sealed={r.valueSealed ? "" : undefined} data-seal-base={r.value_raw ?? ""} value={draft.v} onChange={(e) => setDraft((x) => ({ ...x, v: e.target.value }))} rows={2} required maxLength={500} onInput={(e) => e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "提供価値を書いてください（空のままでは決定できません）")} className="w-full border-b hairline py-1 text-sm bg-transparent" />
      <p className="text-[11px] text-ink-3 mt-2">だから、お客様は</p>
      <GrowText multiline name="after_experience" data-sealed data-seal-empty-keeps data-seal-base={r.experience_value_v1 || r.experience_value || ""} value={draft.e} onChange={(e) => setDraft((x) => ({ ...x, e: e.target.value }))} rows={2} maxLength={500} className="w-full border-b hairline py-1 text-sm bg-transparent" placeholder="…と感じることができる" />
      {/* 体験価値を空にして決めても、サーバは元の文を残す（空にはならない）。押す前に知らせる */}
      {!draft.e.trim() && <p className="text-[12px] text-warm mt-1 leading-relaxed">{r.experience_value_v1?.trim() ? `空のまま決定しても、体験価値は消えません。いまの文（${experienceBody(r.experience_value_v1)}）がそのまま残ります。` : "この欄が空のままでは、組の数に入りません。"}</p>}
      {findBlank(draft.v, draft.e) && <p className="text-[12px] text-warm mt-1 leading-relaxed">「{findBlank(draft.v, draft.e)}」の空欄が残っています。御社の数字や言葉に書き換えてください。分からないときは、その部分を外した文にしても構いません。</p>}
      <p className="text-[11px] text-ink-3 mt-1">それぞれ500字まで</p>
    </>
  );
}

/** ふわっと診断の一覧。辞書の印は即時、AIの点検は checked があるときだけ */
export function VagueList({ rows, diags, dropped = [], redraftError = null, unreviewed = 0 }: { rows: Row[]; diags: Diag[]; dropped?: Row[]; redraftError?: string | null; unreviewed?: number }) {
  const edits = useEdits<Now>(); // 開いている「一部自社で直す」の欄と、できなかった理由（組ごと）
  // 「この組だけAIに頼む」を最後に押した組。失敗したとき、その組のすぐ下に知らせる
  const [asked, setAsked] = useState<string | null>(null);
  // 「この組だけAIに頼む」を押したときの、その組の並びの位置を決める点数。AIの新しい点数で並べ替えると、押した組が画面の外へ動き、案が出たことに気づけないため、押す前の場所に置いておく
  const [place, setPlace] = useState<Record<string, number>>({});
  const dmap = new Map(diags.map((d) => [d.row_id, d]));
  const undecidedId = (id: string) => rows.some((r) => r.id === id) && dmap.get(id)?.resolved == null;
  edits.prune(undecidedId);
  const flagged = rows.map((r) => {
    const d = dmap.get(r.id);
    const dict = [...findVague(r.value_raw), ...findVague(r.experience_value_v1)];
    const concrete = hasConcrete(r.value_raw);
    const score = d && d.resolved !== "accepted" ? d.vague_score : 0;
    // AIがレビュー済みで「具体的（0）」かつ案なし → 辞書や簡易判定の印があっても、AIの判断を優先して一覧から外す（下の「AIは問題なし」に出す）
    const aiOk = !!d && d.resolved == null && d.vague_score === 0 && !d.suggestion_value && !d.edited; // レビューのあとで文が直された組は、AIがいまの文を見ていないので、ここに入れない
    // 編集欄を開いている組は、描き直しで印が外れても一覧に残す（書いた文ごと消さない）
    const undecided = d?.resolved !== "kept" && d?.resolved !== "accepted" && d?.resolved !== "held";
    // 点数は0だが、前に出たAIの案が残っている未決の組（「この案で決定する」などで決めたあと「もう一度見直す」で戻した組）。
    // 印が無くても一覧に出す（出さないと、見直すために戻した組が、この画面のどこにも出なくなる）
    const stale = !!d && d.resolved == null && score === 0 && !!d.suggestion_value;
    // AIのレビューのあとで、STEP 1 などで文が直された未決の組。AIの指摘・点数・案は、直す前の文へのもの
    const edited = !!d && d.resolved == null && !stale && !!d.edited;
    return { r, d, dict, concrete, score, aiOk, stale, edited, show: undecided && (edits.isOpen(r.id) || ((dict.length > 0 || score >= 1 || !concrete || stale) && !aiOk)), okShow: !edits.isOpen(r.id) && aiOk && (dict.length > 0 || !concrete) };
  });
  const aiOkRows = flagged.filter((x) => x.okShow);
  const flaggedList = flagged.filter((x) => x.show).sort((a, b) => (place[b.r.id] ?? b.score) - (place[a.r.id] ?? a.score) || b.dict.length - a.dict.length);

  // 決めた組（この案で決定／初期案のまま）。一覧からは消えるが、行はシートに残っている。ここで見直せる
  const decided = rows.map((r) => ({ r, d: dmap.get(r.id) })).filter((x) => x.d && (x.d.resolved === "accepted" || x.d.resolved === "kept"));
  // 「決定」は、AIの案のまま決めたときと、御社が書き直して決めたとき（AIの案が無い組も含む）の両方に付く。いまの文がAIの案と同じときだけ「AIの案で決定」と出す
  const same = (a: string | null, b: string | null) => cut(a ?? "", MAX.value).trim() === cut((b ?? "").trim(), MAX.value).trim();
  const sameAsAi = (r: Row, d: Diag) => !!d.suggestion_value && same(r.value_raw, d.suggestion_value) && (!d.suggestion_experience || same(r.experience_value_v1, d.suggestion_experience));
  // 「初期案のまま」は、はじめの文のまま決めた組にだけ出す。一度決めて（AIの案・御社の直し）から見直しで戻し、「いまの文のままにする」で決めた組
  //（点数0で、前の案が残っている）は、はじめの文ではないので、いまの文がAIの案と同じなら「AIの案で決定」、違えば「いまの文のまま決定」と出す
  const decidedLabel = (r: Row, d: Diag) => d.resolved === "kept" ? (d.vague_score === 0 && d.suggestion_value ? (sameAsAi(r, d) ? "AIの案で決定" : "いまの文のまま決定") : "初期案のまま")
    : sameAsAi(r, d) ? "AIの案で決定" : "御社で直して決定";
  const decidedBlock = decided.length > 0 && (
    <details className="mt-10 rounded-[var(--radius)] border-2 border-navy overflow-hidden">
      <summary className="cursor-pointer list-none bg-navy text-on-accent px-5 py-4 flex flex-wrap items-center gap-x-4 gap-y-1 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-paper text-navy num font-bold text-[16px] shrink-0">{decided.length}</span>
        <span className="flex-1 min-w-[200px]">
          <span className="serif block text-[18px] leading-tight">決めた組</span>
          <span className="block text-[12px] text-on-accent/80 mt-0.5">御社が選択を済ませた組。シートには残っています。開くと一覧が出ます<span data-edit><span data-admin-only>（「もう一度見直す」で決める前に戻せます）</span><span data-member-only>（見直しは担当者が行います）</span></span></span>
        </span>
        <span className="text-[12px] text-on-accent/80 shrink-0">▼ 開く／閉じる</span>
      </summary>
      <ul className="px-5 py-2 divide-y divide-hair bg-paper">
        {decided.map(({ r, d }) => (
          <li key={r.id} className="py-2.5 flex flex-wrap items-start gap-x-3 gap-y-1 text-sm">
            <span className="num text-xs text-ink-3 w-6 pt-0.5">{r.seq}</span>
            <span className="flex-1 min-w-[240px]"><span className="serif">{r.value_raw}</span>{r.experience_value_v1 && <span className="block text-ink-2 text-[13px]">だから、お客様は {experienceBody(r.experience_value_v1)}</span>}{noExp(r) && <NoExpNote />}{aiDraft(r) === "exp" && <span className="block text-[12px] text-verify mt-0.5">体験価値は、まだ確定していないAIの下書きです。<span data-edit>STEP 1 の一覧で、<span data-admin-only>この組を「確定」するか、直して確定すると、御社の組として数に入ります。</span><span data-member-only>御社の担当者（主担当）が「確定」すると、組の数に入ります。</span></span></span>}{findBlank(r.value_raw, r.experience_value_v1) && <span className="block text-[12px] text-warm mt-0.5">「{findBlank(r.value_raw, r.experience_value_v1)}」の空欄が残っています。<span data-edit>御社の数字や言葉には、STEP 1 の一覧にあるこの組の「直す」から書き換えられます。</span></span>}</span>
            <span className="text-[11px] text-ink-3 whitespace-nowrap">{decidedLabel(r, d!)}</span>
            <ResultForm adminOnly done={DONE.reopen(r.seq)} action={reopenDiagnosis}><input type="hidden" name="row_id" value={r.id} /><button className="btn-text text-xs" type="submit">もう一度見直す</button></ResultForm>
          </li>
        ))}
      </ul>
    </details>
  );

  const droppedBlock = dropped.length > 0 && (
    <details className="mt-6 rounded-[var(--radius)] border hairline overflow-hidden">
      <summary className="cursor-pointer list-none bg-paper-2 text-ink-2 px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-paper border hairline text-ink-3 num font-bold text-[14px] shrink-0">{dropped.length}</span>
        <span className="flex-1 min-w-[200px]">
          <span className="serif block text-[16px] leading-tight">却下した組</span>
          <span className="block text-[12px] text-ink-3 mt-0.5">使わないと決めた組。組数には数えません。シートには残っています<span data-edit><span data-admin-only>（ここから戻せます）</span><span data-member-only>（担当者がここから戻せます）</span></span></span>
        </span>
        <span className="text-[12px] text-ink-3 shrink-0">▼ 開く／閉じる</span>
      </summary>
      <ul className="px-5 py-2 divide-y divide-hair bg-paper">
        {dropped.map((r) => (
          <li key={r.id} className="py-2.5 flex flex-wrap items-start gap-x-3 gap-y-1 text-sm text-ink-3">
            <span className="num text-xs w-6 pt-0.5">{r.seq}</span>
            <span className="flex-1 min-w-[240px] line-through"><span className="serif">{r.value_raw}</span>{r.experience_value_v1 && <span className="block text-[13px]">だから、お客様は {experienceBody(r.experience_value_v1)}</span>}</span>
            <ResultForm adminOnly done={DONE.reopen(r.seq)} action={reopenDiagnosis}><input type="hidden" name="row_id" value={r.id} /><button className="btn-text text-xs" type="submit">戻す</button></ResultForm>
          </li>
        ))}
      </ul>
    </details>
  );

  if (rows.length === 0 && dropped.length === 0) return <p className="text-sm text-ink-2 mt-3">まだ組がありません。先に STEP 1 で提供価値・体験価値の組を出してください。</p>;
  const aiOkBlock = aiOkRows.length > 0 && (
    <details className="mt-8 rounded-[var(--radius)] border-2 border-fact overflow-hidden">
      <summary className="cursor-pointer list-none bg-fact text-on-accent px-5 py-4 flex flex-wrap items-center gap-x-4 gap-y-1 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-paper text-fact num font-bold text-[16px] shrink-0">{aiOkRows.length}</span>
        <span className="flex-1 min-w-[200px]">
          <span className="serif block text-[18px] leading-tight">このままで通用する言葉 ✓</span>
          <span className="block text-[12px] text-on-accent/85 mt-0.5">AIがレビューして「具体的で、どの会社でも言える言葉ではない」と判断した組。言い直しは不要です。開くと内容が見られます</span>
        </span>
        <span className="text-[12px] text-on-accent/85 shrink-0">▼ 開く／閉じる</span>
      </summary>
      {/* ボタンを押すと何が起きるか・押さなくてもよいことを、ボタンのそばに書く（閲覧のみのときはボタンが出ないので、ボタンの説明も出さない） */}
      <p className="px-5 pt-3 bg-paper text-[12px] text-ink-3 leading-relaxed">ここにある組は、何もしなくて構いません{aiOkRows.some((x) => noExp(x.r)) ? "（体験価値が空の組を除きます）" : ""}。<span data-admin-only data-edit>「このままでよい」を押すと、いまの文のまま「決めた組」に移ります（そこから「もう一度見直す」で戻せます）。「保留」は、いったん脇に置きます（この画面からは外れ、STEP 1 の一覧に「保留」として残ります）。「保留」のボタンは、確認セッションで封をした組には出ません。</span></p>
      <ul className="px-5 py-2 divide-y divide-hair bg-paper">
        {aiOkRows.map(({ r, dict, concrete }) => (
          <li key={r.id} className="py-2.5 flex flex-wrap items-start gap-x-3 gap-y-1 text-sm">
            <span className="num text-xs text-ink-3 w-6 pt-0.5">{r.seq}</span>
            <span className="flex-1 min-w-[240px]"><span className="serif">{r.value_raw}</span>{r.experience_value_v1 && <span className="block text-ink-2 text-[13px]">だから、お客様は {experienceBody(r.experience_value_v1)}</span>}{noExp(r) && <NoExpNote />}<span className="block text-[11px] text-ink-3 mt-0.5">{dict.length > 0 ? `どの会社でも言える語：${[...new Set(dict)].join("・")}` : ""}{!concrete ? "　数字・固有名詞は見当たらない（AIは文脈から具体的と判断）" : ""}</span></span>
            <span className="flex gap-1">
              <ResultForm done={DONE.keep(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="keep" /><Base r={r} /><button className="btn-text text-xs" type="submit">このままでよい</button></ResultForm>
              {!r.sealed && <ResultForm done={DONE.hold(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="hold" /><Base r={r} /><button className="btn-text text-xs" type="submit">保留</button></ResultForm>}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );

  // 印がつかず、どの一覧・どの枠にも出ない組（レビューの記録はあり、まだ決めておらず、言い直し案も無い）。数と居場所を知らせる（書いた組が消えたように見えないように）
  const quietRows = flagged.filter((x) => x.d && x.d.resolved == null && !x.d.suggestion_value && !x.show && !x.okShow && !x.d.edited);
  const quiet = quietRows.length;
  const quietNoExp = quietRows.filter((x) => noExp(x.r)).map((x) => `No.${x.r.seq}`).join("・");
  const quietNote = quiet > 0 && <p className="mt-6 rounded-[var(--radius)] bg-paper-2 px-4 py-3 text-[13px] text-ink-2 leading-relaxed max-w-[40em]">印がつかなかった組が <span className="num font-semibold text-ink">{quiet}</span> 組あります。この画面の一覧には出ませんが、消えてはいません（文は STEP 1 の一覧で見られます）。{quietNoExp ? <>このうち {quietNoExp} は体験価値（だから、お客様は…）が空で、組の数に入りません。<span data-edit>STEP 1 の一覧にあるその組の「直す」から書けます。</span>{quietRows.some((x) => !noExp(x.r)) && "ほかの組は、何もしなくて構いません。"}</> : "これらの組は、何もしなくて構いません。"}</p>;

  if (flaggedList.length === 0) return <><p className="text-sm text-ink-2 mt-3">{unreviewed > 0 ? (rows.some((r) => dmap.has(r.id)) ? "いま決める組はありません。" : `いま決める組はありません。AIのレビューがまだの組が ${unreviewed} 組あります。上のボタンでAIにレビューを頼んでください。`) : "言い直しが必要な組はありません。"}</p>{quietNote}{aiOkBlock}{decidedBlock}{droppedBlock}</>;
  return (
    <>
    <p className="mt-4 text-[12px] text-ink-3">まだ決めていない組（{flaggedList.length}）── 印がついた理由と、AIの言い直し案。</p>
    <p data-admin-only className="mt-2 text-[12px] text-ink-3 leading-relaxed max-w-[52em]">各組のボタン：「この案で決定する」（AIの言い直し案が出ている組に出ます）は、AIの案に置き換えて決めます。「初期案（自社入力）のままにする」「いまの文のままにする」は、いまの文のまま決めます。「一部自社で直す」は、御社が書き直して決めます。この3つで決めた組は、下の「決めた組」に移り、そこから見直せます。「保留にする」は、いったん脇に置きます（この画面からは外れ、STEP 1 の一覧に「保留」として残ります）。「却下する」は、使わないと決めた組です（組の数から外れ、下の「却下した組」に移ります。そこから戻せます）。確認セッションで封をした組には、「保留にする」「却下する」は出ません。</p>
    <p data-member-only className="mt-2 rounded-[var(--radius)] border hairline bg-paper px-4 py-3 text-[13px] text-ink-2 leading-relaxed max-w-[40em]">決定・保留・却下と、決めた組の見直しは、御社の担当者（主担当）が行います。メンバーの方は、内容を確かめて、AIに別の言い直し案を頼めます。</p>
    <ol className="mt-2 divide-y divide-hair">
      {flaggedList.map(({ r, d, dict, concrete, score, stale, edited }) => (
        <li key={r.id} className="py-4 pl-4 tag-line tag-hypo">
          <div className="flex items-start gap-4">
            <span className="num text-xs text-ink-3 w-6 pt-1">{r.seq}</span>
            <div className="flex-1 min-w-0">
              <p className="serif text-[16px] leading-snug"><span className="text-[11px] text-ink-3 font-normal mr-1.5">御社は</span><Mark text={valueBody(r.value_raw)} />{r.sealed && <span className="ml-2 align-middle"><SealBadge label={r.sealed} /></span>}</p>
              {r.experience_value_v1 && <p className="text-[15px] leading-snug mt-0.5"><span className="text-[11px] text-ink-3 mr-1.5">だから、お客様は</span><Mark text={experienceBody(r.experience_value_v1)} /></p>}
              {noExp(r) && !edits.isOpen(r.id) && <p className="text-[13px] leading-relaxed mt-0.5 text-warm">体験価値（だから、お客様は…）が空です。空のままでは、組の数に入りません。<span data-admin-only data-edit>下の「一部自社で直す」で書いて決めると、1組になります。</span><span data-member-only data-edit>STEP 1 の一覧にあるこの組の「直す」から書けます。</span></p>}
              <p className="text-[12px] mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
                {dict.length > 0 && <span className="text-warm font-semibold">どの会社でも言える語：{[...new Set(dict)].join("・")}</span>}
                {!concrete && <span className="text-warm font-semibold">数字・固有名詞が見当たらない</span>}
                {aiDraft(r) && <span className="text-verify">{aiDraft(r) === "all" ? "AIの下書き" : "体験価値はAIの下書き"}（STEP 1 で、まだ承認していない組です。ここで決めると、御社の組になります）</span>}
                {stale && <span className="text-ink-2">一度決めたあと、見直すために戻した組です。下は、決める前にAIが出した案です。</span>}
                {edited && <span className="text-ink-2">AIのレビューのあとで、この組の文が変わっています。{score >= 1 ? "AIの指摘は変わる前の文へのものなので、出していません。" : ""}{d?.suggestion_value ? "下は、変わる前の文にAIが出した案です。" : ""}</span>}
                {d && d.resolved !== "accepted" && !stale && !edited && (Array.isArray(d.issues) ? d.issues : []).map((i, k) => <span key={k} className="text-warm font-semibold">AI：{i}</span>)}
                {score > 0 && !edited && (
                  <span className="inline-flex items-center gap-1.5 text-hypo" title="AIの見立て：1＝少しふわっと／2＝ふわっと／3＝どの会社でも言える">
                    <span className="inline-flex gap-0.5" aria-hidden>{[1, 2, 3].map((k) => <span key={k} className={`inline-block w-2 h-2 rounded-full ${k <= score ? "bg-hypo" : "border border-hypo/60"}`} />)}</span>
                    {VAGUE_LABEL[score] ?? ""}
                  </span>
                )}
              </p>
              {(!d || d.resolved == null) && (
                edits.isOpen(r.id) ? (
                  <form action={async (fd) => { showResultNotice(null); const from = window.location.pathname; const res = await callAction(() => resolveDiagnosisWithResult(fd)); if (res.ok) { edits.close(r.id); if (window.location.pathname === from) showDoneNotice(DONE.accept(r.seq)); } else if ("moved" in res && res.moved) { edits.close(r.id); const e = String(fd.get("after_experience") ?? "").trim(); showResultNotice(res.error ?? null); keepLostText(`御社は ${String(fd.get("after") ?? "")}${e ? `　だから、お客様は ${e}` : ""}`); } else edits.setErr(r.id, { text: res.error ?? "保存できませんでした。", now: "now" in res ? res.now : undefined }); }} className="mt-3 rounded-[var(--radius)] bg-navy-soft px-4 py-3">
                    <input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="accept" /><input type="hidden" name="editing" value="1" />
                    <label className="block text-[11px] text-navy">{d?.suggestion_value && !stale && !edited ? "AIの案を元に、御社の言葉で直す（加筆・修正してから決定）" : "御社の言葉で直す（数字・固有名詞・条件を足すと強くなります）"}</label>
                    <EditFields r={r} initial={stale || edited ? { v: r.value_raw ?? "", e: r.experience_value_v1 ?? "" } : { v: d?.suggestion_value ?? r.value_raw ?? "", e: d?.suggestion_experience ?? r.experience_value_v1 ?? "" }} rev={edits.err(r.id)?.n ?? 0} now={edits.err(r.id)?.now} />
                    {r.sealed && <SealReason />}
                    {edits.err(r.id) && <p role="alert" className="mt-2 text-[13px] text-warm whitespace-pre-line break-words">{edits.err(r.id)!.text}</p>}
                    <div className="mt-2 flex gap-2"><button className="btn-primary" type="submit">この内容で決定する</button><button type="button" data-cancel className="btn-text" onClick={() => edits.close(r.id)}>やめる</button></div>
                  </form>
                ) : (
                  <div className={`mt-3 rounded-[var(--radius)] px-4 py-3 ${d?.suggestion_value ? "bg-navy-soft" : "bg-paper-2"}`}>
                    {d?.suggestion_value ? (
                      <>
                        <p className="text-[11px] text-navy">{stale ? (same(r.value_raw, d.suggestion_value) && (!d.suggestion_experience || same(r.experience_value_v1, d.suggestion_experience)) ? "前に出たAIの言い直し案（いまの文と同じです）" : "前に出たAIの言い直し案（いまの文とは違います。「この案で決定する」を押すと、いまの文がこの案に置き換わります）") : edited ? "変わる前の文にAIが出した言い直し案（「この案で決定する」を押すと、いまの文がこの案に置き換わります）" : "AIの言い直し案"}</p>
                        <p className="text-sm mt-1"><span className="text-[11px] text-ink-3 mr-1.5">御社は</span><Blanks text={valueBody(d.suggestion_value)} /></p>
                        {d.suggestion_experience ? <p className="text-sm text-ink-2 mt-0.5"><span className="text-[11px] text-ink-3 mr-1.5">だから、お客様は</span><Blanks text={experienceBody(d.suggestion_experience)} /></p>
                          : !noExp(r) && <p className="text-[12px] text-ink-2 mt-0.5">体験価値（だから、お客様は…）への案はありません。この案で決めると、体験価値はいまの文のまま残ります。</p>}
                        {findBlank(d.suggestion_value, d.suggestion_experience) && <p className="mt-2 text-[12px] text-ink-2 leading-relaxed">「{findBlank(d.suggestion_value, d.suggestion_experience)}」は、AIが分からなかったところを、御社に入れていただく空欄です（数字や名前など）。<span data-admin-only data-edit>「この案で決定する」を押すと、空欄のまま決まります。{(stale || edited) && !(same(r.value_raw, d.suggestion_value) && (!d.suggestion_experience || same(r.experience_value_v1, d.suggestion_experience))) ? "「一部自社で直す」を押すと、この案ではなく、いまの文が入ります。案の言葉を使うときは、先に写しておき、空欄を御社の数字や言葉にして書いてください。" : "「一部自社で直す」を押して、御社の数字や言葉に書き換えてから決めるのがおすすめです。"}</span></p>}
                      </>
                    ) : (
                      <p className="text-[12px] text-ink-2">{edited ? "AIは、変わったあとの文をまだ見ていません" : d ? "AIは言い直し案を出していません（印の理由を見て、御社で直すか、AIに案を頼めます）" : "まだAIのレビュー前です。いまの印は、言葉の特徴から自動で付けたものです。上のボタンでAIにレビューを頼むと、AIの見立てと、ふわっとしている組には言い直し案が出ます"}</p>
                    )}
                    {(d?.redraft_history?.length ?? 0) > 0 && (
                      <details className="mt-3 text-[12px]">
                        <summary className="cursor-pointer text-navy font-semibold">前に出た案から選ぶ（{d!.redraft_history!.length}）</summary>
                        <ul className="mt-2 space-y-2">
                          {/* 新しい順に並べる。戻すときは位置ではなく中身を送る */}
                          {d!.redraft_history!.map((h, k) => ({ e: decodeVague(h), k })).filter((x): x is { e: VagueEntry; k: number } => !!x.e).reverse().map(({ e, k }) => (
                            <li key={k} className="rounded-[var(--radius)] border hairline bg-paper px-3 py-2">
                              <p className="text-[13px] text-ink leading-snug">{e.v}</p>
                              {e.e && <p className="text-[12px] text-ink-2 leading-snug mt-0.5">だから、お客様は {experienceBody(e.e)}</p>}
                              <ResultForm action={restoreDiagnosis} className="mt-1.5">
                                <input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="v" value={e.v} /><input type="hidden" name="e" value={e.e ?? ""} />
                                <button className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} type="submit">この案に戻す</button>
                              </ResultForm>
                            </li>
                          ))}
                        </ul>
                        <p className="text-[11px] text-ink-3 mt-1.5">戻すと、いまの案はここ（前に出た案）に移ります。<span data-admin-only>戻した案は、上の「この案で決定する」で決めてください。</span><span data-member-only>決定は、御社の担当者（主担当）が行います。</span></p>
                      </details>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {d?.suggestion_value && <ResultForm done={DONE.accept(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="accept" /><Base r={r} /><input type="hidden" name="after" data-sealed={r.valueSealed ? "" : undefined} data-seal-base={r.value_raw ?? ""} value={d.suggestion_value} /><input type="hidden" name="after_experience" data-sealed data-seal-base={r.experience_value_v1 || r.experience_value || ""} value={d.suggestion_experience ?? r.experience_value_v1 ?? ""} />{r.sealed && <SealReason />}<button className={OPT + " border-navy bg-navy text-on-accent font-semibold hover:brightness-110"} type="submit">この案で決定する</button></ResultForm>}
                      <ResultForm done={DONE.keep(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="keep" /><Base r={r} /><button className={OPT + " border-ink-3 bg-paper text-ink hover:bg-paper-2"} type="submit">{stale || edited || aiDraft(r) ? "いまの文のままにする" : "初期案（自社入力）のままにする"}</button></ResultForm>
                      <form action={async (fd) => { setAsked(r.id); setPlace((x) => ({ ...x, [r.id]: x[r.id] ?? score })); showResultNotice(null); const from = window.location.pathname; const res = await callAction(() => redraftDiagnosis(fd)); if (window.location.pathname !== from) return; if (!res.ok) { if (res.error) showResultNotice(res.error); } else if ("fresh" in res && res.fresh) showDoneNotice(`No.${r.seq} に、AIの新しい言い直し案が入りました。`); }} data-busy-timeout="300000" data-busy-label="AIが言い直し案を作っています。1分ほどかかることがあります。このままお待ちください…"><input type="hidden" name="row_id" value={r.id} /><button className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} type="submit">{d?.suggestion_value ? "この組だけAIで別案を出す" : "この組だけAIに言い直し案を頼む"}</button></form>
                      <button type="button" data-admin-only data-edit className={OPT + " border-navy bg-paper text-navy hover:bg-navy-soft"} onClick={() => edits.open(r.id)}>一部自社で直す</button>
                      {!r.sealed && <ResultForm done={DONE.hold(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="hold" /><Base r={r} /><button className={OPT + " border-ink-3 bg-paper text-ink-2 hover:bg-paper-2"} type="submit">保留にする</button></ResultForm>}
                      {!r.sealed && <ResultForm done={DONE.drop(r.seq)} action={resolveDiagnosisWithResult}><input type="hidden" name="row_id" value={r.id} /><input type="hidden" name="action" value="drop" /><Base r={r} /><button className={OPT + " border-ink-3 bg-paper text-ink-3 hover:bg-paper-2 hover:text-ink"} type="submit" title="インパクトに欠ける・使わない組を外します。シートには残り、あとで戻せます">却下する</button></ResultForm>}
                    </div>
                    {edited && <p data-edit className="mt-3 text-[12px] text-ink-2 leading-relaxed">{score >= 1 ? `いまの文をAIに見てもらうには、上の「${d?.suggestion_value ? "この組だけAIで別案を出す" : "この組だけAIに言い直し案を頼む"}」を押してください。` : "いまの文をAIに見てもらうには、この一覧の上にある「AIにもう一度レビューしてもらう」を押してください。"}</p>}
                    {redraftError && asked === r.id && <p data-retry-notice className="mt-3 text-[13px] leading-relaxed"><span className="font-semibold text-warm">AI：</span>{redraftError}</p>}
                  </div>
                )
              )}
            </div>
          </div>
        </li>
      ))}
    </ol>
    {quietNote}
    {aiOkBlock}
    {decidedBlock}
    {droppedBlock}
    </>
  );
}
