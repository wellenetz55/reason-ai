import Link from "next/link";
import type { Gate } from "@/lib/gates";
import { NOT_READY } from "@/lib/stages";
import { fmtMeeting } from "@/lib/meetings";

/**
 * 各ステップ画面の最下部に必ず置く「次へ」。
 * 進める：紺のボタン／自分で満たす条件が残っている：条件の文＋灰色ボタン／ベレネッツ側で開く：暖色で面談待ちと明記。
 */
export function NextStepBar({ gate, meeting }: { gate: Gate; meeting?: { label: string; at: string | null; held: boolean; candidates?: string[]; failed?: boolean; passed?: boolean } | null }) {
  const n = gate.next;
  const notReady = !!n && NOT_READY.has(n.key);
  // ベレネッツ側で開く段階で、間に面談が挟まるなら「次」はその面談。
  // 面談が実施済み・予定の日時を過ぎたときは、「日程はご連絡します」「面談のあとに開きます」と出さず、開くのを待つ段階だと伝える
  const over = !!meeting && (meeting.held || !!meeting.passed);
  if (meeting && gate.byOperator && !gate.ready) {
    return (
      <section className="mt-16 border-t hairline pt-6 flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className="min-w-[240px] flex-1">
          <p className="text-[11px] text-ink-3">次</p>
          <p className="mt-0.5">
            <span className="text-[10px] font-semibold tracking-[0.12em] text-warm mr-2">ベレネッツ面談</span>
            <span className="serif text-[17px]">{meeting.label}</span>
          </p>
          <p className="text-[13px] mt-1 max-w-[40em] text-warm">
            {meeting.held ? "面談は終わっています。" : meeting.passed ? "予定の日時を過ぎました。面談が終わっているときは、" : meeting.failed ? "日程を読み込めませんでした。少し待って、画面を読み込み直してください。" : meeting.at ? `${fmtMeeting(meeting.at)} に行います。` : (meeting.candidates?.length ?? 0) > 1 ? <><span data-admin-only>候補日から1つ選んでください（上の欄）。</span><span data-member-only>候補日が届いています。日程は御社の担当者（主担当）が選びます。</span></> : "日程はベレネッツからご連絡します。お待ちください。"}
            {over ? `ベレネッツが${n ? ` ${n.step} ${n.label} ` : "次のステップ"}を開くまで、少しお待ちください。${meeting.held ? "" : "面談がまだのときは、ベレネッツから日程をご連絡します。"}` : n && `面談のあと、${n.step} ${n.label} が開きます。`}
          </p>
        </div>
        <span className="btn-primary opacity-40 cursor-not-allowed" aria-disabled="true">{over ? "ベレネッツが開きます" : "面談のあとに開きます"}</span>
      </section>
    );
  }
  return (
    <section className="mt-16 border-t hairline pt-6 flex flex-wrap items-center gap-x-8 gap-y-3">
      <div className="min-w-[240px] flex-1">
        <p className="text-[11px] text-ink-3">次のステップ</p>
        {n ? (
          <p className="mt-0.5">
            <span className="num text-[10px] font-semibold tracking-[0.12em] text-navy mr-2">{n.step}</span>
            <span className="serif text-[17px]">{n.label}</span>
          </p>
        ) : gate.laterNotReady ? (
          <p className="serif text-[17px] mt-0.5">面談でご案内します</p>
        ) : (
          <p className="serif text-[17px] mt-0.5">最終ステップ</p>
        )}
        <p className={`text-[13px] mt-1 max-w-[40em] ${gate.byOperator || notReady ? "text-warm" : "text-ink-2"}`}>{notReady ? "次の段階の画面は準備中です。できあがりしだい、ここから進めるようになります。それまでは、この段階の見直しを進めてください。" : gate.memberNote ? <><span data-admin-only>{gate.note}</span><span data-member-only>{gate.memberNote}</span></> : gate.note}</p>
      </div>
      {n && (
        notReady ? (
          <span className="btn-primary opacity-40 cursor-not-allowed" aria-disabled="true">準備中</span>
        ) : gate.ready ? (
          <Link href={n.href} className="btn-primary">次へ：{n.label} →</Link>
        ) : (
          <span className="btn-primary opacity-40 cursor-not-allowed" aria-disabled="true">
            {gate.byOperator ? "面談のあとに開きます" : `次へ：${n.label} →`}
          </span>
        )
      )}
    </section>
  );
}
