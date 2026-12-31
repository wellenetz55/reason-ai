"use client";
import { useState } from "react";
import { PROFILE_ITEMS, STATUS_LABEL_ITEM, itemNow } from "@/lib/profileItems";
import { nl } from "@/lib/limits";
import { callAction } from "@/lib/callAction";

type Now = { text: string; pending: string };
type Item = { key: string; draft: string | null; value: string | null; status: string; tag: string | null; source: string | null };
const TAG: Record<string, string> = { fact: "事実", verify: "要確認", hypothesis: "仮説" };
const tagCls: Record<string, string> = { fact: "tag-fact", verify: "tag-verify", hypothesis: "tag-hypo" };

/** 「直す」「答える」の文の欄。中身は state で持つ（保存できなかったとき、送信後のフォームの初期化で書いた文が消えないように） */
function AfterField({ initial, placeholder, opened, now, rev }: { initial: string; placeholder?: string; /** 開いたときの内容 */ opened: Now; /** 開いているあいだに変わっていた、いまの内容 */ now?: Now; /** 保存に失敗するたびに変わる数 */ rev: number }) {
  const [text, setText] = useState(initial);
  const [base, setBase] = useState(opened);
  const [seen, setSeen] = useState(rev);
  // 変わっていて保存されなかったとき：書き換えていなければ、いまの文に入れ替える（書いた文は残す）
  if (rev !== seen) {
    setSeen(rev);
    if (now) { if (nl(text) === nl(base.text)) setText(now.text); setBase(now); }
  }
  return <><BaseFields now={base} /><input type="hidden" name="editing" value="1" /><textarea name="after" value={text} onChange={(e) => setText(e.target.value)} rows={4} required maxLength={2000} className="w-full border-b hairline py-2 text-sm" autoFocus placeholder={placeholder} /></>;
}

/** 見ていた内容。サーバで、別の画面で変わっていないかを確かめる */
const BaseFields = ({ now }: { now: Now }) => <><input type="hidden" name="base_text" value={now.text} /><input type="hidden" name="base_pending" value={now.pending} /></>;

/**
 * 「御社の説明」の項目一覧。A は AI 下書き → 直す／承認／保留。B は問いに御社が答える（AI の仮説は薄く）。
 * 一括承認は置かない（設計方針）。
 */
export function ProfileItems({ items, bq, oneLiner, review, drafted = true }: {
  items: Item[];
  bq: Record<string, string>;
  oneLiner: string | null;
  review: (fd: FormData) => Promise<{ ok: boolean; error?: string; now?: Now }>; drafted?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState<{ at: string; text: string; n: number; now?: Now } | null>(null); // できなかった項目（at）と、そこに出す文
  const byKey = new Map(items.map((i) => [i.key, i]));
  // できなかったときだけ、その項目の下に知らせる。編集欄は、保存できたときだけ閉じる
  const act = (key: string, closes = false) => async (fd: FormData) => {
    const res = await callAction(() => review(fd));
    setErr(res.ok ? null : { at: key, text: res.error ?? "保存できませんでした。", n: Date.now(), now: "now" in res ? res.now : undefined });
    if (res.ok && closes) setEditing(null);
  };
  const edit = (key: string | null) => { setErr(null); setEditing(key); };
  const errLine = (key: string) => err?.at === key && <p role="alert" className="mt-2 text-[13px] text-warm whitespace-pre-line break-words">{err.text}</p>;

  const baseOf = (def: (typeof PROFILE_ITEMS)[number]) => ({ opened: itemNow(def, byKey.get(def.key)), rev: err?.at === def.key ? err.n : 0, now: err?.at === def.key ? err.now : undefined });

  const renderA = (def: (typeof PROFILE_ITEMS)[number]) => {
    const it = byKey.get(def.key);
    const status = def.fixed ? (oneLiner ? "approved" : "empty") : (it?.status ?? "empty");
    const shown = def.fixed ? oneLiner : (status === "approved" || status === "fixed" ? it?.value : status === "held" ? (it?.value ?? it?.draft) : it?.draft);
    const tag = status === "fixed" ? "fact" : (it?.tag ?? "hypothesis");
    const open = editing === def.key;
    return (
      <li key={def.key} className={`py-5 ${status === "held" ? "opacity-50" : ""}`}>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h3 className="serif text-[15px]">{def.label}</h3>
          <span className="text-[11px] text-ink-3">{status === "draft" && it?.source === "御社が書いた文" ? "御社の修正案（承認待ち）" : STATUS_LABEL_ITEM[status]}</span>
          {status !== "empty" && !def.fixed && <span className="text-[11px] text-ink-3">· {TAG[tag] ?? tag}</span>}
          {it?.source && status !== "empty" && <span className="text-[11px] text-ink-3 truncate max-w-[40ch]">· {it.source}</span>}
        </div>
        {def.hint && <p className="text-[12px] text-ink-3 mt-0.5">{def.hint}</p>}
        {open ? (
          <form action={act(def.key, true)} className="mt-2">
            <input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="fix" />
            <AfterField initial={shown ?? ""} {...baseOf(def)} />
            <p className="text-[11px] text-ink-3 mt-1">2000字まで</p>
            {errLine(def.key)}
            <div className="mt-2 flex gap-2"><button className="btn-primary" type="submit">確定</button><button type="button" className="btn-text" onClick={() => edit(null)}>やめる</button></div>
          </form>
        ) : (
          <>
            {(status === "approved" || status === "fixed" || (status === "held" && !!it?.value)) && it?.draft && it.draft !== it.value && (
              <div className="mt-2 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-4 py-3 text-sm">
                <p className="text-[11px] font-semibold text-navy">メンバーの修正案（担当者の承認待ち）</p>
                <p className="mt-1 whitespace-pre-line leading-relaxed">{it.draft}</p>
                <div className="mt-2 flex gap-2" data-admin-only>
                  <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="fix" /><input type="hidden" name="after" value={it.draft} /><BaseFields now={itemNow(def, it)} /><button className="btn-text text-navy" type="submit">この案に直す</button></form>
                  <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="dismiss" /><BaseFields now={itemNow(def, it)} /><button className="btn-text" type="submit">見送る</button></form>
                </div>
              </div>
            )}
            <p className={`tag-line ${status === "empty" ? "tag-none" : tagCls[tag] ?? "tag-hypo"} pl-4 mt-2 text-sm leading-relaxed whitespace-pre-line ${shown ? "" : "text-ink-3"}`}>
              {shown || (def.fixed ? "適合診断の記録がまだありません" : drafted ? "資料に見つかりませんでした。「直す」から書けます" : "まだ下書きがありません。資料を登録して上の「資料から下書きを作る」を押すか、「直す」から書けます")}
            </p>
            {!def.fixed && (
              <div className="mt-2 flex gap-1">
                <button type="button" data-edit className="btn-text" onClick={() => edit(def.key)}>直す</button>
                {status === "draft" && (
                  <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="approve" /><input type="hidden" name="shown" value={it?.draft ?? ""} /><button className="btn-text text-navy" type="submit">承認</button></form>
                )}
                {status !== "held" && status !== "empty" && (
                  <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="hold" /><button className="btn-text" type="submit">保留</button></form>
                )}
                {(status === "approved" || status === "fixed" || status === "held") && (
                  <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="reopen" /><BaseFields now={itemNow(def, it)} /><button className="btn-text" type="submit">戻す</button></form>
                )}
              </div>
            )}
            {errLine(def.key)}
          </>
        )}
      </li>
    );
  };

  const renderB = (def: (typeof PROFILE_ITEMS)[number]) => {
    const it = byKey.get(def.key);
    const answered = it?.status === "fixed" && it.value;
    const open = editing === def.key || (!answered && editing === null && false);
    return (
      <li key={def.key} className="py-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h3 className="serif text-[15px]">{def.label}</h3>
          <span className="text-[11px] text-ink-3">{answered ? "回答済み" : "未回答"}</span>
        </div>
        <p className="text-sm text-ink-2 mt-1 max-w-[40em] leading-relaxed">{bq[def.key] || "（問いの文面はベレネッツが設定します）"}</p>
        {/* メンバーの回答（承認待ち）：回答済みの項目に出した書き直し、または未回答の項目への回答 */}
        {it?.draft && (answered ? it.draft !== it.value : it.source === "御社が書いた文") && (
          <div className="mt-2 rounded-[var(--radius)] border border-navy/30 bg-navy-soft px-4 py-3 text-sm">
            <p className="text-[11px] font-semibold text-navy">メンバーの回答（担当者の承認待ち）</p>
            <p className="mt-1 whitespace-pre-line leading-relaxed">{it.draft}</p>
            <div className="mt-2 flex gap-2" data-admin-only>
              <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="answer" /><input type="hidden" name="after" value={it.draft} /><BaseFields now={itemNow(def, it)} /><button className="btn-text text-navy" type="submit">この回答にする</button></form>
              {answered && <form action={act(def.key)}><input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="dismiss" /><BaseFields now={itemNow(def, it)} /><button className="btn-text" type="submit">見送る</button></form>}
            </div>
          </div>
        )}
        {it?.draft && !answered && it.source !== "御社が書いた文" && (
          <p className="tag-line tag-hypo pl-4 mt-2 text-[13px] text-ink-3 leading-relaxed whitespace-pre-line">AIの仮説：{it.draft}</p>
        )}
        {open ? (
          <form action={act(def.key, true)} className="mt-2">
            <input type="hidden" name="key" value={def.key} /><input type="hidden" name="action" value="answer" />
            <AfterField initial={it?.value ?? (it?.source === "御社が書いた文" ? it?.draft ?? "" : "")} placeholder="御社の言葉で" {...baseOf(def)} />
            <p className="text-[11px] text-ink-3 mt-1">2000字まで</p>
            {errLine(def.key)}
            <div className="mt-2 flex gap-2"><button className="btn-primary" type="submit">保存</button><button type="button" className="btn-text" onClick={() => edit(null)}>やめる</button></div>
          </form>
        ) : (
          <>
            {answered && <p className="tag-line tag-fact pl-4 mt-2 text-sm leading-relaxed whitespace-pre-line">{it!.value}</p>}
            <div className="mt-2"><button type="button" data-edit className="btn-text" onClick={() => edit(def.key)}>{answered ? "書き直す" : "答える"}</button></div>
            {errLine(def.key)}
          </>
        )}
      </li>
    );
  };

  return (
    <div>
      <ol className="divide-y divide-hair">{PROFILE_ITEMS.filter((d) => d.group === "A").map(renderA)}</ol>
      <h3 className="serif text-[17px] mt-12">御社にお聞きしたいこと</h3>
      <p className="text-sm text-ink-2 mt-1 max-w-[40em]">資料には書いていないことです。キックオフでも話題にしますので、いま思うところを書いておいてください。AIの仮説は参考までに。</p>
      <ol className="divide-y divide-hair mt-2">{PROFILE_ITEMS.filter((d) => d.group === "B").map(renderB)}</ol>
    </div>
  );
}
