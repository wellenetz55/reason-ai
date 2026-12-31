import { STAGES } from "@/lib/stages";

/** シートを読み込めなかったときの文。空の一覧や「0組」を出すと、書いた組が消えたように見えるため、代わりに出す */
export function LoadFailedNote({ className = "", what = "組" }: { className?: string; what?: string }) {
  return (
    <p role="alert" className={`rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em] ${className}`}>
      御社の{what}を読み込めませんでした。読み込めなかっただけで、保存した{what}が消えたわけではありません。少し待って、画面を読み込み直してください。続くときは「エラーレポート」からお知らせください。
    </p>
  );
}

/** 画面のほとんどが組の一覧でできている段階で、読み込めなかったときの画面 */
export function LoadFailed({ stageKey, what }: { stageKey: string; what?: string }) {
  return (
    <div>
      <h1 className="serif text-[28px] leading-tight">{STAGES.find((x) => x.key === stageKey)?.label ?? ""}</h1>
      <LoadFailedNote className="mt-10" what={what} />
    </div>
  );
}
