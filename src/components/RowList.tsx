"use client";
import { valueBody, experienceBody } from "@/lib/subject";
import { useEffect, useRef, useState } from "react";
import { DwellField } from "@/components/DwellField";
import clsx from "clsx";
import { reviewRowWithResult } from "@/app/(app)/sheet/diverge/actions";
import { callAction } from "@/lib/callAction";
import { SealReason, SealBadge } from "@/components/SealReason";
import { Blanks } from "@/components/Blanks";
import { findBlank } from "@/lib/vague";
import { nl } from "@/lib/limits";
import { forWhom } from "@/lib/forWhom";
import { GrowText } from "@/components/GrowText";

type Row = {
  id: string; seq: number; value_raw: string | null; experience_value_v1: string | null; experience_value?: string | null; target: string | null; one_liner: string | null;
  target_tag: string | null; facet: string | null; round: number; status: string; created_by: string; confirmed_at: string | null;
  sealed?: string | null; // 封をした確認セッション名（封の対象の組だけ）
  valueSealed?: boolean; // 提供価値（御社は）が封の対象か。体験価値だけが封の組で、提供価値だけを直すときに「変更の理由」を求めない
  statusSealed?: boolean; // 保留・却下のまま封をしたか（直しても戻らない）
};

export function RowList({ rows, facets }: { rows: Row[]; facets: { key: string; label: string }[] }) {
  const label = (k: string | null) => facets.find((f) => f.key === k)?.label ?? "";
  const visible = rows.filter((r) => r.status !== "merged");
  if (visible.length === 0) {
    return <p className="text-sm text-ink-3">まだ1組もありません。上の問いに答えるか、AIに下書きを出させてください。</p>;
  }
  return (
    <ol className="divide-y divide-hair">
      {visible.map((r) => <RowItem key={r.id} row={r} facetLabel={label(r.facet)} />)}
    </ol>
  );
}

function RowItem({ row, facetLabel }: { row: Row; facetLabel: string }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(row.value_raw ?? "");
  const [exp, setExp] = useState(row.experience_value_v1 ?? "");
  const [base, setBase] = useState({ v: "", e: "" }); // 編集欄を開いたときの文（開いているあいだに保存済みの文が変わっていないかを、サーバで確かめる）
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false); // 「直す」で保存できた直後か（メンバーの直しには「確定」の印が付かず、保存できたか分からないため）
  const hasExp = !!row.experience_value_v1;
  // 開くたびに最新の行の内容で入力欄を埋める（AIの下書きが後から付いた場合に空欄で上書きしないため）
  const startEdit = () => {
    setText(row.value_raw ?? "");
    setExp(row.experience_value_v1 ?? "");
    setBase({ v: row.value_raw ?? "", e: row.experience_value_v1 ?? "" });
    setErr(null);
    setSaved(false);
    setEditing(true);
  };
  const save = async (fd: FormData) => {
    const r = await callAction(() => reviewRowWithResult(fd));
    if (r.ok) { setErr(null); setEditing(false); setSaved(true); return; }
    // 開いているあいだに文が変わっていたとき：書き換えていない欄だけ、いまの文に入れ替える（書いた文は残す）
    const now = "now" in r ? r.now : undefined;
    if (now) {
      setText((t) => (nl(t) === nl(base.v) ? now.value : t));
      setExp((t) => (nl(t) === nl(base.e) ? now.experience : t));
      setBase({ v: now.value, e: now.experience });
    }
    setErr(r.error ?? "保存できませんでした。");
  };
  // 確定・承認・保留・戻す：できなかったときだけ、その組の下に知らせる
  const quick = async (fd: FormData) => { const r = await callAction(() => reviewRowWithResult(fd)); setErr(r.ok ? null : r.error ?? "保存できませんでした。"); };
  const shownAt = useRef<number>(Date.now());
  useEffect(() => { shownAt.current = Date.now(); }, [row.id]);
  const blank = findBlank(row.value_raw, row.experience_value_v1); // AIが分からず空けた所（【要：実数】など）が残っているか
  const editBlank = findBlank(text, exp);
  const isDraft = row.created_by === "ai";
  const held = row.status === "held" || row.status === "dropped";
  const stays = held && !!row.statusSealed; // 文を直しても、保留・却下のまま（サーバ側の決まりと同じ）
  const statusLabel = row.status === "dropped" ? "却下" : "保留";
  const confirmed = !!row.confirmed_at && !held;
  const tag = row.target_tag?.includes("仮説") ? "tag-hypo" : isDraft ? "tag-verify" : "tag-none";

  return (
    <li id={`row-${row.seq}`} className={clsx("py-4 pl-4 tag-line scroll-mt-20 md:scroll-mt-6", confirmed ? "border-l-navy" : tag, held && "bg-grey-row opacity-70")}>
      <div className="flex flex-wrap sm:flex-nowrap items-start gap-x-4 gap-y-2">
        <span className="num text-xs text-ink-3 w-6 pt-1.5">{row.seq}</span>
        <div className="flex-1 min-w-0">
          {editing ? (
            <form action={save}>
              <input type="hidden" name="row_id" value={row.id} />
              <input type="hidden" name="action" value="fix" />
              <input type="hidden" name="base" value={base.v} /><input type="hidden" name="base_experience" value={base.e} />
              <DwellField since={shownAt} />
              <label className="block text-[11px] text-ink-3">御社は</label>
              <GrowText multiline name="after" data-sealed={row.valueSealed ? "" : undefined} data-seal-base={row.value_raw ?? ""} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={500} className="serif w-full text-[18px] leading-snug border-b hairline" />
              <label className="block text-[11px] text-ink-3 mt-3">だから、お客様は</label>
              <GrowText multiline name="after_experience" data-sealed data-seal-base={row.experience_value_v1 || (exp.trim() && row.experience_value) || ""} value={exp} onChange={(e) => setExp(e.target.value)} rows={2} maxLength={500} placeholder="〜と感じることができる" className="w-full text-[16px] leading-snug border-b hairline" />
              {/* 却下の組は、書いても数に入らないことがあるので出さない。STEP 5 で書き直した文も一緒に空になる（サーバの決まり）ので、押す前に知らせる */}
              {!exp.trim() && row.status !== "dropped" && <p className="mt-1 text-[12px] text-warm leading-relaxed">この欄が空のままでは、20組・30組の数に入りません。</p>}
              {!exp.trim() && row.experience_value_v1 && row.experience_value && nl(row.experience_value).trim() !== nl(row.experience_value_v1).trim() && <p className="mt-1 text-[12px] text-warm leading-relaxed">空で保存すると、STEP 5 で書き直した体験価値も消えます。</p>}
              <p className="mt-1 text-[11px] text-ink-3">それぞれ500字まで</p>
              {editBlank && <p className="mt-2 text-[12px] text-warm leading-relaxed">「{editBlank}」は、AIが分からなかったところの空欄です。御社の数字や言葉に書き換えてください。分からないときは、その部分を外した文にしても構いません。</p>}
              {row.sealed && <SealReason />}
              {stays && <p className="mt-2 text-[12px] text-ink-2 leading-relaxed">確認セッションで封をした時点で「{statusLabel}」だった組です。文は直せますが、「{statusLabel}」のまま残ります（使う組には戻りません）。</p>}
              {err && <p role="alert" className="mt-2 text-[13px] text-warm whitespace-pre-line break-words">{err}</p>}
              <div className="mt-2 flex gap-2">
                <button className="btn-primary" type="submit">{stays ? `文を直す（${statusLabel}のまま）` : <><span data-admin-only>直して確定</span><span data-member-only>直す（担当者の確定待ち）</span></>}</button>
                <button className="btn-text" type="button" onClick={() => { setErr(null); setEditing(false); }}>やめる</button>
              </div>
            </form>
          ) : (
            <>
              <p className="serif text-[18px] leading-snug"><span className="text-[12px] text-ink-3 font-normal mr-1.5">御社は</span><Blanks text={valueBody(row.value_raw)} /></p>
              {hasExp ? (
                <p className="text-[16px] leading-snug mt-1 text-ink"><span className="text-[12px] text-ink-3 mr-1.5">だから、お客様は</span><Blanks text={experienceBody(row.experience_value_v1)} /></p>
              ) : (
                <button type="button" data-edit onClick={startEdit} className="mt-1 text-[14px] text-warm hover:underline underline-offset-4 text-left">だから、お客様は…？　← 体験価値を書くと1組になります</button>
              )}
            </>
          )}
          <p className="text-xs text-ink-3 mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
            {facetLabel && <span>{facetLabel}</span>}
            {row.target && <span className="min-w-0 break-words">{forWhom(row.target)}</span>}
            {isDraft && <span className="text-verify">AIの下書き</span>}
            {row.target_tag === "仮説（体験価値はAI下書き）" ? <span className="text-hypo">体験価値はAIの下書き</span> : row.target_tag?.includes("仮説") && <span className="text-hypo">仮説</span>}
            {held && <span>{statusLabel}</span>}
            {confirmed && <span className="text-navy font-medium">確定</span>}
            {row.sealed && <SealBadge label={row.sealed} />}
          </p>
          {!editing && !held && blank && <p className="text-[12px] text-warm mt-1.5 leading-relaxed">「{blank}」の空欄が残っています。<span data-edit>「直す」を押して、御社の数字や言葉に書き換えてください。</span></p>}
          {row.one_liner && <p className="text-sm text-ink-2 mt-1">一言で：{row.one_liner}</p>}
          {!editing && saved && !confirmed && <p role="status" data-member-only className="mt-2 text-[13px] text-navy">保存しました。{stays ? `「${statusLabel}」のまま残ります。` : held ? "使う組に戻すのは、御社の担当者（主担当）が行います。" : "この文でよいかは、御社の担当者（主担当）が見て確定します。"}</p>}
          {!editing && err && <p role="alert" className="mt-2 text-[13px] text-warm">{err}</p>}
        </div>
        {!editing && (
          <div className="flex flex-wrap gap-1 shrink-0 pt-1 w-full sm:w-auto pl-10 sm:pl-0">
            <button type="button" data-edit className="btn-text" onClick={startEdit}>直す</button>
            {!isDraft && !held && !confirmed && (
              <form action={quick}>
                <input type="hidden" name="row_id" value={row.id} />
                <input type="hidden" name="action" value="confirm" />
                <DwellField since={shownAt} />
                <input type="hidden" name="shown" value={row.value_raw ?? ""} /><input type="hidden" name="shown_experience" value={row.experience_value_v1 ?? ""} />
                <button className="btn-text text-navy" type="submit">確定</button>
              </form>
            )}
            {confirmed && (
              <form action={quick}>
                <input type="hidden" name="row_id" value={row.id} />
                <input type="hidden" name="action" value="unconfirm" />
                <button className="btn-text" type="submit">確定を外す</button>
              </form>
            )}
            {(isDraft || held) && !(held && row.sealed) && (
              <form action={quick}>
                <input type="hidden" name="row_id" value={row.id} />
                <input type="hidden" name="action" value="approve" />
                <DwellField since={shownAt} />
                <input type="hidden" name="shown" value={row.value_raw ?? ""} /><input type="hidden" name="shown_experience" value={row.experience_value_v1 ?? ""} />
                <button className="btn-text" type="submit">{held ? "戻す" : "承認"}</button>
              </form>
            )}
            {!held && !row.sealed && (
              <form action={quick}>
                <input type="hidden" name="row_id" value={row.id} />
                <input type="hidden" name="action" value="hold" />
                <button className="btn-text" type="submit">保留</button>
              </form>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
