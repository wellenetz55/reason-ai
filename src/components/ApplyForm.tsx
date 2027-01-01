"use client";
import type { ReactNode } from "react";
import { applyProgram } from "@/app/(app)/diagnosis/actions";
import { showResultNotice } from "@/components/ResultForm";
import { callAction } from "@/lib/callAction";

/**
 * 「このプログラムに申し込む」のフォーム。受け付けられたら、受付の表示が出るホームを開き直す。
 * ふつうの画面の移り方では送らない：申込前のホームは診断結果へ送るので、ホームから来た画面は「ホームの中身は診断結果」と覚えていて、
 * 申し込んだあともホームへ行けず、受付の表示が出ないまま診断結果に残る
 */
export function ApplyForm({ preview, className, children }: { preview: boolean; className?: string; children: ReactNode }) {
  return (
    <form data-admin-only className={className} action={preview ? undefined : async () => {
      showResultNotice(null);
      const from = window.location.pathname;
      const res = await callAction(applyProgram);
      if (window.location.pathname !== from) return; // 待つ間に別の画面へ移っていたら、開き直さない（そこで書きかけの文が消えるため）
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 上の理由で、わざと開き直す
      if (res.ok) window.location.assign("/");
      else if (res.error) showResultNotice(res.error);
    }}>
      {children}
    </form>
  );
}
