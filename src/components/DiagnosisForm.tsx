"use client";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { callAction, endBusy } from "@/lib/callAction";
import { showDoneNotice, showResultNotice } from "@/components/ResultForm";

/**
 * base：保存した（またはいま保存されている）内容の時刻。kept：保存はしたが、使われなかった入力があるなど、欄を残して知らせるとき。
 * warn：欄の内容はすべて保存したが、そのあとの処理で知らせることがあるとき（欄は保存した内容に入れ替える）。done：できたことの文。to：保存したあとに移る画面
 */
export type DiagnosisSaved = { ok: boolean; error?: string; base?: string; kept?: string; warn?: string; done?: string; to?: string };

const time = (s: string | null | undefined) => (s ? new Date(s).getTime() : 0);

/**
 * 管理画面「適合診断の結果を書く」「適合診断の記録」「面談の記録」のフォーム。できなかったとき・使われなかった入力があるときは、書いた文と選んだ値を欄に残す。
 * 欄（children）は、手を付けたあとはそのまま持っておき、すべて保存できたときに新しい内容に入れ替える
 *（保存すると空の段が詰まって順番が変わるので、描き直しのたびに欄の一部だけが入れ替わると、条件と引用の組み合わせがずれるため）。
 * 手を付けていない欄は、AIの下書きなどの新しい内容が届いたら入れ替える（別の画面から戻っても、この部品は前の状態のまま残るため）。
 * footer（期限とボタン）は、公開の操作で変わるので、いつも新しいものを出す。
 * after はフォームの外（すぐ下）に置く、form="…" でつないだ欄（書き起こしの登録）。すべて保存できたときだけ、選んだファイル・貼り付けた文を空に戻す
 */
export function DiagnosisForm({ action, base, footer, after, id, busyTimeout, className, children }: {
  action: (fd: FormData) => Promise<DiagnosisSaved>; /** いま保存されている内容の時刻 */ base: string | null; footer: ReactNode; after?: ReactNode; id?: string; /** AIを呼ぶなど、長く待つときの上限（ミリ秒） */ busyTimeout?: string; className?: string; children: ReactNode;
}) {
  const router = useRouter();
  const [shown, setShown] = useState({ children, n: 0, saved: 0 }); // saved：保存できて入れ替えた回数（期限の欄も、そのときだけ保存した内容に戻す）
  const typed = useRef(0); // 打った回数。保存を待つ間に続きを打ったら、保存できても欄を入れ替えない（続きの文が消えるため）
  const [mine, setMine] = useState(base); // 欄の元になっている内容の時刻。保存の直前に、サーバでいまの時刻と比べる
  const [follow, setFollow] = useState<string | null>(null); // 保存できたので、この時刻より新しい内容が届いたら欄を入れ替える
  const [dirty, setDirty] = useState(false); // 欄に手を付けたか
  if (follow !== null ? time(base) >= time(follow) : !dirty && (time(base) > time(mine) || (!base && !!mine))) { // 後ろの条件は、リセットで結果が消えたとき（消した内容を欄に残さない）
    setFollow(null);
    setDirty(false);
    setMine(base);
    setShown({ children, n: shown.n + 1, saved: shown.saved + (follow !== null ? 1 : 0) });
  }
  return (<>
    <form id={id} data-busy-timeout={busyTimeout} className={className} onChange={() => { typed.current += 1; }} onReset={(e) => e.preventDefault()} action={async (fd) => {
      showResultNotice(null);
      const at = typed.current;
      const from = window.location.pathname;
      const res = await callAction(() => action(fd));
      if (!res.ok) endBusy();
      // 手を付けていない欄は、上で新しい内容に入れ替わるので、時刻はそのとき合わせる（先に合わせると入れ替わらず、次に押すと前の内容で上書きする）
      if ("base" in res && res.base !== undefined && (res.ok || dirty)) setMine(res.base || null);
      if (res.ok && !res.kept && res.base && typed.current === at) setFollow(res.base);
      if (window.location.pathname !== from) return;
      if (!res.ok) showResultNotice(res.error ?? "保存できませんでした。少し待って、もう一度お試しください。");
      else if (res.kept) showResultNotice(res.kept);
      else if (res.to) router.push(res.to);
      else if (res.warn) showResultNotice(res.warn);
      else showDoneNotice(res.done ?? "保存しました");
    }}>
      <input type="hidden" name="base" value={mine ?? ""} />
      <div key={`fields-${shown.n}`} onChange={() => { if (!dirty) setDirty(true); }} className="space-y-10">{shown.children}</div>
      <Fragment key={`foot-${shown.saved}`}>{footer}</Fragment>
    </form>
    {after !== undefined && <div key={`after-${shown.saved}`} onChange={() => { typed.current += 1; }}>{after}</div>}
  </>);
}
