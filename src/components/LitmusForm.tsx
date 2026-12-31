"use client";
import { useRef, useState, type ReactNode } from "react";
import { callAction } from "@/lib/callAction";
import { MARKS } from "@/lib/litmus";

type Result = { ok: boolean; error?: string; /** 送っているあいだに欄を変えた（その変更はまだ保存していない） */ later?: boolean };

/**
 * STEP 6 の2つのフォーム（2問・市場の評価）の外枠。中の欄はそのまま子として渡す。
 * 保存できなかったとき（通信が切れた・保存の失敗・変更の理由が無い）は、選んだ値と書いた文を欄に残し、理由をボタンの下に出す。
 * 保存できたときは「保存しました」を出し、変更の理由の欄だけを空に戻す（ほかの欄は、いま入っている値＝保存した値のまま）
 */
export function LitmusForm({ action, className, children }: { action: (fd: FormData) => Promise<Result>; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLFormElement>(null);
  const changed = useRef(false); // 送っているあいだに欄を変えたか
  const [res, setRes] = useState<Result | null>(null);
  return (
    <form
      ref={ref} className={className}
      onReset={(e) => e.preventDefault()}
      // 保存のあとに欄を変えたら「保存しました」を消す（まだ保存していない変更が、保存済みに見えないように）
      onChange={() => { changed.current = true; if (res?.ok) setRes(null); }}
      action={async (fd) => {
        setRes(null);
        changed.current = false;
        const r: Result = await callAction(() => action(fd));
        const later = changed.current;
        if (r.ok && !later) {
          const reason = ref.current?.querySelector<HTMLTextAreaElement>('textarea[name="seal_reason"]');
          if (reason) reason.value = "";
        }
        setRes({ ...r, later });
      }}
    >
      {children}
      {res && (res.ok && !res.later
        ? <p role="status" className="text-[13px] text-navy">保存しました。</p>
        : <p role="alert" className="text-[13px] text-warm leading-relaxed">{res.ok ? "保存しました。ただし、保存しているあいだに変えた内容は、まだ保存していません。もう一度保存してください。" : res.error ?? "保存できませんでした。少し待って、もう一度お試しください。"}</p>)}
    </form>
  );
}

/**
 * 保存されている値（まだ答えていない組では、AIの仮判定）を初めの値にして、選んだ値を持つ。
 * defaultValue / defaultChecked に任せると、保存のあと・AIの仮判定が付いたあとに値が変わっても、表示が前のまま残る（その状態で保存すると、古い値で上書きされる）。
 * 自分で選んだ値は、保存されるまで残す（AIを待つあいだに選んだ値を、AIの仮判定で置き換えない）
 */
function usePick(saved: string): [string, (v: string) => void] {
  const [pick, setPick] = useState<string | null>(null);
  if (pick !== null && pick === saved) setPick(null); // 保存された値と同じになったら、以後は保存されている値に従う
  return [pick ?? saved, setPick];
}

/** ◎○△× の欄 */
export function MarkSelect({ name, saved, label }: { name: string; saved: string; label: string }) {
  const [v, setV] = usePick(saved);
  return (
    <select name={name} aria-label={label} value={v} onChange={(e) => setV(e.target.value)} className="border-b hairline py-0.5 bg-transparent">
      <option value="">—</option>
      {MARKS.map((mk) => <option key={mk.v} value={mk.v}>{mk.label}</option>)}
    </select>
  );
}

/** はい／いいえ／わからない の欄 */
export function YesNoRadios({ name, saved }: { name: string; saved: string }) {
  const [cur, setCur] = usePick(saved);
  return (
    <>
      {[["yes", "はい"], ["no", "いいえ"], ["", "わからない"]].map(([v, l]) => (
        <label key={v} className="inline-flex items-center gap-1.5">
          <input type="radio" name={name} value={v} checked={cur === v} onChange={() => setCur(v)} />{l}
        </label>
      ))}
    </>
  );
}
