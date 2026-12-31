"use client";
import { useState, type ReactNode } from "react";

/**
 * 組ごとの開け閉め（STEP 6・7）。open は「開いておきたいか」（まだ終わっていない組・候補がある組）。
 * 開いている組で保存して open が false に変わっても、勝手に閉じない（いま保存した内容と「保存しました」が、押したとたんに見えなくなるため）。
 * 閉じている組で open が true に変わったとき（候補が届いたなど）は開く。
 */
export function RowDetails({ open: want, children }: { open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(want);
  const [prev, setPrev] = useState(want);
  if (want !== prev) {
    setPrev(want);
    if (want) setOpen(true);
  }
  return <details open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>{children}</details>;
}
