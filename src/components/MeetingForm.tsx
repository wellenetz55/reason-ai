"use client";
import type { ReactNode } from "react";
import { updateMeeting } from "@/app/(admin)/admin/actions";
import { useFields } from "@/lib/useFields";
import { ResultForm } from "@/components/ResultForm";

/** 会社ページの面談1件（日時・会議URL・実施済）。別の画面やお客様の操作で変わった内容を、開いたままの古い欄の内容で上書きしない */
export function MeetingForm({ id, label, at, url, held, children }: { id: string; label: string; /** datetime-local の形（日本時間） */ at: string; url: string; /** 実施済の日時（表示用）。まだなら null */ held: string | null; children: ReactNode }) {
  const f = useFields({ at, url });
  return (
    <ResultForm className="flex flex-wrap gap-3 items-center" action={async (fd) => {
      const sent = { at: String(fd.get("scheduled_at") ?? ""), url: String(fd.get("meeting_url") ?? "") };
      const res = await updateMeeting(fd);
      if (res.ok) f.saved(sent); else if (res.now) f.moved(res.now);
      return res;
    }}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="seen_at" value={f.base.at} /><input type="hidden" name="seen_url" value={f.base.url} />
      <span className="w-32">{label}</span>
      <input type="datetime-local" name="scheduled_at" required value={f.vals.at} onChange={(e) => f.set("at", e.target.value)} className="border-b hairline py-1 num" />
      <input type="url" name="meeting_url" value={f.vals.url} onChange={(e) => f.set("url", e.target.value)} placeholder="会議URL（Zoom / Meet など）" className="border-b hairline py-1 flex-1 min-w-[260px]" />
      <button className="btn-text" type="submit">保存</button>
      {held ? <span className="text-xs inline-flex items-center gap-2">実施済 {held}<button className="btn-text text-xs" type="submit" name="unheld" value="1" title="押し間違いのとき。記録は残ります" data-confirm="実施済を戻します。面談で自動で進んだ会社の状態は戻りません（必要なら下の「状態を変える」で戻してください）。よろしいですか？">戻す</button></span> : (
        <button className="btn-text" type="submit" name="held" value="1" data-confirm="実施済にすると、会社の状態が次の段階に進み、お客様の画面で次のステップが開くことがあります。よろしいですか？">実施済にする</button>
      )}
      {children}
    </ResultForm>
  );
}
