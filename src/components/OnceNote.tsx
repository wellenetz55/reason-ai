"use client";
import { useEffect, useState, type ReactNode } from "react";

/** 直前の操作の結果の知らせ。次に何かを送ったら消す（次の操作ができなかったとき、前の「保存しました」が並んで残らないように） */
export function OnceNote({ children }: { children: ReactNode }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const hide = () => setGone(true);
    document.addEventListener("submit", hide, true);
    return () => document.removeEventListener("submit", hide, true);
  }, []);
  return gone ? null : children;
}
