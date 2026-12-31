"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * STEP 1 を面を選ばずに開いたとき、おすすめとして出している面をURLに残す（開いた直後に1回だけ。見た目は変わらない）。
 * 残さないと、「1組足す」「AIに下書きを出させる」のあとに面をURLへ残すための移動で画面が作り直され、書きかけの文が消える
 */
export function PinFacet({ facet }: { facet: string }) {
  const router = useRouter();
  useEffect(() => { router.replace(`/sheet/diverge?facet=${facet}${window.location.hash}`, { scroll: false }); }, [router, facet]);
  return null;
}
