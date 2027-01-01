"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

/**
 * 左メニューの外枠。PC（md以上）は常に表示。
 * スマホでは上部にロゴと「メニュー」ボタンだけを出し、押すと開く（ページ移動で閉じる）。
 * メニューの中身はページのいちばん上に入るので、途中まで送った所で押したときは上へ動かす（動かさないと画面の外に開き、何も起きないように見える）。「閉じる」で元の位置に戻す。
 */
export function SideNav({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const from = useRef(0); // 開いたときの位置
  const back = useRef(false); // 「閉じる」で閉じたか、別のタブで開くリンクを押したか（別の画面へ移るときは戻さない）
  useEffect(() => setOpen(false), [path]);
  useLayoutEffect(() => {
    if (open) window.scrollTo({ top: 0, behavior: "instant" });
    else if (back.current) window.scrollTo({ top: from.current, behavior: "instant" });
    back.current = false;
  }, [open]);
  return (
    <>
      <div className="md:hidden print:hidden sticky top-0 z-40 bg-paper border-b hairline px-4 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">{brand}</div>
        <button type="button" onClick={() => { if (open) back.current = true; else from.current = window.scrollY; setOpen(!open); }} aria-expanded={open} className="shrink-0 rounded-full border hairline px-3 py-1 text-[13px] text-ink-2">
          {open ? "閉じる" : "メニュー"}
        </button>
      </div>
      <aside onClick={(e) => { const a = (e.target as HTMLElement).closest("a"); if (!a) return; back.current = open && a.target === "_blank"; setOpen(false); }} className={`${open ? "flex" : "hidden"} md:flex print:hidden w-full md:w-[260px] shrink-0 border-b md:border-b-0 md:border-r hairline px-6 py-8 flex-col`}>
        {children}
      </aside>
    </>
  );
}
