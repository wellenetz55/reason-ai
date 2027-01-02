"use client";
import { useState, type ReactNode } from "react";
import { answerHomework } from "@/app/(app)/homework/actions";
import { KeepForm } from "@/components/KeepForm";

/**
 * 宿題の回答フォーム。書き始めたときの宿題の文（base_title）を持っておき、途中でベレネッツが直したことをサーバで確かめる。
 * 画面の描き直し（ほかの宿題を送ったときなど）では替えず、この宿題について「文が直された」と知らせたときだけ、新しい文に替える
 */
export function HomeworkForm({ title, children }: { title: string; children: ReactNode }) {
  const [base, setBase] = useState(title);
  return (
    <KeepForm className="mt-4 space-y-3 max-w-[40em]" noticeClassName="whitespace-pre-line" action={async (fd) => {
      const r = await answerHomework(fd);
      if (r?.now !== undefined) setBase(r.now);
      return r;
    }}>
      <input type="hidden" name="base_title" value={base} />
      {children}
    </KeepForm>
  );
}
