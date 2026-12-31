import { fmtMeeting, safeMeetingUrl } from "@/lib/meetings";
import type { MeetingNext as M } from "@/server/meetingNext";
import { KickoffPicker } from "@/components/KickoffPicker";
import { chooseMeeting, requestOtherDates } from "@/app/(app)/meetings/actions";

/**
 * ステップの出口に置く「次はベレネッツとの面談」の案内。
 * done=true（このステップの作業が一通り終わった）なら暖色で強く、そうでなければ控えめに。
 */
export function MeetingNextBlock({ m, done, before, about = "絞った言葉を、ベレネッツと画面を見ながら一緒に確認します。この面談のあと、ベレネッツが次のステップを開きます。" }: { m: M; done: boolean; before: string; about?: string }) {
  if (m.held) return null;
  // 予定を読めなかったときは、「まだ日程が無い」「次は面談」と言い切らない（実施済みのこともあるため）
  if (m.failed) return <p role="alert" className="mt-14 rounded-md border border-warm bg-warm-soft px-4 py-3 text-[13px] leading-relaxed max-w-[44em]">{m.label}の予定を読み込めませんでした。少し待って、画面を読み込み直してください。続くときは「エラーレポート」からお知らせください。</p>;
  return (
    <section className={`mt-14 rounded-md border px-6 py-6 ${done ? "border-warm bg-warm-soft" : "hairline bg-paper-2"}`}>
      <p className="text-[11px] tracking-[0.12em] font-semibold text-warm">次は、ベレネッツとの面談</p>
      <h2 className="serif text-[24px] leading-tight mt-1">{m.label}</h2>
      <p className="text-[14px] text-ink-2 mt-3 max-w-[44em]">
        {done ? `${before}は、ここまでです。` : `${before}が終わると、次は${m.label}です。`}
        {about}
      </p>
      <div className="mt-4 rounded-md bg-paper border hairline px-4 py-3 text-[14px]">
        {m.candidates.length > 1 ? (
          <div>
            <p><span className="text-[11px] text-ink-3 mr-3">日程</span>ベレネッツから候補日が <span className="num font-semibold">{m.candidates.length}</span> 件届いています。<span data-admin-only>ご都合のよい日時を1つ選んでください。</span></p>
            <KickoffPicker dates={m.candidates} action={chooseMeeting} label={m.label} kind={m.kind} declineAction={requestOtherDates} />
          </div>
        ) : m.at ? (
          <p>
            <span className="text-[11px] text-ink-3 mr-3">日程</span>
            <span className="num font-semibold">{fmtMeeting(m.at)}</span>
            {safeMeetingUrl(m.url) && <a href={safeMeetingUrl(m.url)!} target="_blank" rel="noreferrer" className="ml-4 underline text-navy">会議に参加する</a>}
          </p>
        ) : m.passed ? (
          // 予定の日時を過ぎて、まだ「実施済み」になっていないとき。「日程のご連絡をします」と出すと、済んだ面談がもう一度あるように見える
          <p><span className="text-[11px] text-ink-3 mr-3">日程</span>予定の日時を過ぎました。{m.kind !== "midcheck" && "面談が終わっているときは、ベレネッツが次のステップを開くまで、少しお待ちください。"}面談がまだのときは、ベレネッツから日程をご連絡します。</p>
        ) : (
          <p><span className="text-[11px] text-ink-3 mr-3">日程</span>ベレネッツから日程のご連絡をしますので、お待ちください。</p>
        )}
      </div>
      {done && !m.passed && <p className="text-[12px] text-ink-3 mt-3">面談までの間も、前のステップに戻って足したり磨き直したりして構いません。</p>}
    </section>
  );
}
