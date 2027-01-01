import { STAGES } from "@/lib/stages";

/** シートを読み込めなかったときの文。空の一覧や「0組」を出すと、書いた組が消えたように見えるため、代わりに出す */
export function LoadFailedNote({ className = "", what = "組" }: { className?: string; what?: string }) {
  return (
    <p role="alert" className={`rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em] ${className}`}>
      御社の{what}を読み込めませんでした。読み込めなかっただけで、保存した{what}が消えたわけではありません。少し待って、画面を読み込み直してください。続くときは「エラーレポート」からお知らせください。
    </p>
  );
}

/**
 * 管理画面の記録・結果・採点を読み込めなかったときの文。空の入力欄を出すと、そのまま保存したとき、前に書いた内容が空で上書きされるため、入力欄の代わりに出す
 */
export function RecordLoadFailed({ what }: { what: string }) {
  return (
    <p role="alert" className="mt-8 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm leading-relaxed max-w-[44em]">
      保存してある{what}を読み込めなかったため、入力欄を出していません（空の欄のまま保存すると、前に書いた内容が消えるため）。保存してある内容はそのまま残っています。少し待って、画面を読み込み直してください。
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
