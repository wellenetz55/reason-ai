"use client";
import { useState } from "react";

/** 保存できなかったときに、その欄のそばに出す文。n は失敗するたびに変わる数、now は開いているあいだに変わっていた、いまの内容 */
export type EditErr<N = undefined> = { text: string; n: number; now?: N };

/**
 * 一覧の中の「直す」「答える」の欄の開け閉めと、できなかった理由を、1件ごとに持つ。
 * 開いている欄を1つしか持たないと、書きかけのまま別の件の「直す」を押したとき（または、先に送った件の保存が終わったとき）に、書いた文が知らせなしに消える
 */
export function useEdits<N = undefined>() {
  const [ids, setIds] = useState<string[]>([]);
  const [errs, setErrs] = useState<Record<string, EditErr<N> | null>>({});
  const setErr = (id: string, e: { text: string; now?: N } | null) => setErrs((x) => ({ ...x, [id]: e && { ...e, n: Date.now() } }));
  return {
    ids,
    isOpen: (id: string) => ids.includes(id),
    open: (id: string) => { setErr(id, null); setIds((x) => (x.includes(id) ? x : [...x, id])); },
    close: (id: string) => { setErr(id, null); setIds((x) => x.filter((k) => k !== id)); },
    /** 一覧から消えた件の欄は、閉じたことにする（あとで一覧に戻ったとき、欄が勝手に開かないように） */
    prune: (live: (id: string) => boolean) => { if (ids.some((id) => !live(id))) setIds(ids.filter(live)); },
    err: (id: string): EditErr<N> | null => errs[id] ?? null,
    setErr,
  };
}
