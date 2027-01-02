import { ClosedStage } from "@/components/ClosedStage";
import { Step0Required } from "@/components/Step0Required";
import { isStep0Ready } from "@/server/gates";
import { STAGES, isStageOpen } from "@/lib/stages";
import { ExportButton } from "@/components/ExportButton";
import { NextStepBar } from "@/components/NextStepBar";
import { StepGuide } from "@/components/StepGuide";
import { loadSeals } from "@/server/seals";
import { sealOn, SEAL_LABEL } from "@/lib/seals";
import { TripleList } from "@/components/TripleList";
import { stepGate } from "@/lib/gates";
import { loadGateCtx } from "@/server/gates";
import { requireCustomer } from "@/lib/session";
import { loadFixedText } from "@/server/ai/client";
import { BECAUSE_TYPES } from "@/lib/because";
import { requestBecauseDrafts } from "./actions";
import { lastAiError, lastBatchNotice } from "@/server/aiGuard";
import { AiNotice } from "@/components/AiNotice";
import { LoadFailed } from "@/components/LoadFailed";

export const maxDuration = 300; // AIの下書き（資料・URLの読み込みを含む）が画面側の待ち時間より先に打ち切られないように

export default async function Page() {
  const { supabase, company, user } = await requireCustomer();
  if (!isStageOpen(STAGES.find((x) => x.key === "trust")!, company.status)) return <ClosedStage stageKey="trust" status={company.status} />;
  if (!(await isStep0Ready(supabase, company.id))) return <Step0Required stageKey="trust" />;
  const [{ data: rows, error: rowsErr }, ctx, fixed] = await Promise.all([
    supabase.from("sheet_rows").select("id, seq, value_raw, experience_value_v1, experience_value, because_phrase, because_tag, because_only_us, because_by, trust_axis, created_at").eq("company_id", company.id).eq("status", "active").order("seq"),
    loadGateCtx(supabase, company.id, company.status),
    loadFixedText("round2_trust_intro"),
  ]);
  // 読めないまま進むと、組が消えたように見える
  if (rowsErr) { console.error("sheet/trust load", rowsErr.code); return <LoadFailed stageKey="trust" />; }
  const gate = stepGate("trust", ctx);
  const aiErr = await lastAiError(supabase, company.id, "because.draft");
  const seals = await loadSeals(supabase, company.id);
  // 封（確認セッション②）：磨いた体験価値、または根拠が「事実」のなぜなら が封の対象
  const list = (rows ?? []).map((r) => {
    const x = (r.experience_value ? sealOn(seals, "sheet_rows.experience_value", r.created_at) : null) ?? (r.because_phrase ? sealOn(seals, "sheet_rows.because_phrase", r.created_at, r.because_by === "ai" ? "hypothesis" : r.because_tag ?? "hypothesis") : null);
    return { ...r, because_only_us: !!r.because_only_us, sealed: x ? SEAL_LABEL[x.session] : null };
  });
  const withB = list.filter((r) => r.because_phrase).length;
  const onlyUs = list.filter((r) => r.because_only_us).length;
  const missing = list.length - withB;
  const drafted = aiErr ? null : await lastBatchNotice(supabase, company.id, user.id, "because.draft", "組", missing); // 下書きが付いたことを、ボタンのそばに出す

  return (
    <div>
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 sm:gap-8">
        <div>
          <h1 className="serif text-[28px] leading-tight">体験価値を磨く</h1>
          <p className="text-ink-2 text-sm mt-2 max-w-[40em]">
            {list.length === 0 ? "まだ組がありません。先に STEP 1 で提供価値・体験価値の組を出してください。" : missing > 0 ? `「なぜなら」が空の組が${missing}組。根拠がつくと、約束が浮つかなくなります。` : "すべての組に「なぜなら」がつきました。"}
            {onlyUs > 0 && <span className="text-navy">　「当社しかありません」と言える組 {onlyUs}。</span>}
          </p>
        </div>
        <div className="sm:text-right shrink-0 serif leading-none">
          <span className="text-[56px]">{withB}</span>
          <span className="text-[20px] text-ink-3"> / {list.length}<span className="text-[13px] font-normal ml-1">組に根拠</span></span>
        </div>
      </header>
      <StepGuide stageKey="trust" />
      <div className="mt-3"><ExportButton stageKey="trust" /></div>

      {fixed && <p className="mt-8 text-sm text-ink-2 leading-relaxed border-l-2 hairline pl-4 max-w-[40em] whitespace-pre-line">{fixed}</p>}

      <section className="mt-8 max-w-[920px]">
        <h2 className="serif text-[18px]">「なぜなら」の書き方</h2>
        <div className="mt-3 rounded-[var(--radius)] bg-navy-soft px-5 py-4 text-sm leading-relaxed max-w-[44em] space-y-2">
          <p>「だから、お客様は〜と感じられる」は<strong>お客様について</strong>語る約束です。「なぜなら」は<strong>御社について</strong>語る根拠です。御社が<em>どうやって</em>その約束を実現しているか──手順・数字・資格・体制・保証のどれかを含めて書きます。</p>
          <p>約束だけで根拠が無いと、どんなに良い言葉でも浮ついて聞こえます。「お客様を大切にするから」「最後までやり遂げるから」は約束の言い換えで、根拠ではありません。</p>
          <p>根拠はたいてい、すでに御社の中にあります。人・手順・材料・検査・実績・採用・研修・お客様の声・専門性。探す角度は次の3つです。</p>
        </div>
        <dl className="mt-4 grid gap-3 md:grid-cols-3">
          {BECAUSE_TYPES.map((t) => (
            <div key={t.key} className="rounded-[var(--radius)] bg-paper-2 px-4 py-4 flex flex-col">
              <dt className="serif text-[15px]">{t.label}</dt>
              <dd className="text-[13px] text-ink mt-1 leading-snug">{t.one}</dd>
              <dd className="text-[12px] text-ink-2 mt-2 leading-relaxed">{t.what}</dd>
              <dd className="text-[12px] text-ink-2 mt-2 leading-relaxed"><span className="text-navy">自問：</span>{t.ask}</dd>
              <dd className="text-[12px] text-ink-3 mt-2 leading-relaxed border-t hairline pt-2">例：{t.example}</dd>
            </div>
          ))}
        </dl>
        <p className="text-[12px] text-ink-3 mt-3 max-w-[44em]">いちばん強いのは「〜するのは、当社しかありません」と言える根拠です。言えそうな組には印をつけてください。無い場合は、お客様が避けたいと感じていることを御社が引き受ける約束を新しく作る（生み出された根拠）ことも検討します。</p>
        <AiNotice message={aiErr} />
        {drafted && <p role="status" className="mt-4 rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em]">{drafted}</p>}
        {missing > 0 && (
          <form action={requestBecauseDrafts} className="mt-5" data-busy-timeout="300000" data-busy-label="AIが下書きを作っています。数分かかることがあります。このままお待ちください…">
            <button className="btn-primary" type="submit">{missing > 10 ? `「なぜなら」が空の${missing}組のうち、まず10組にAIの下書きを付ける` : `「なぜなら」が空の${missing}組に、AIの下書きを付ける`}</button>
            <p className="text-[12px] text-ink-3 mt-2">{missing > 10 ? "AIは一度に10組ずつ進めます。押すたびに次の10組に下書きが付きます。" : ""}御社の説明（STEP 0）から根拠を拾います。材料に無い数字は【要：実数】の印で出します。直すかどうかは御社が決めます。</p>
          </form>
        )}
      </section>

      <section className="mt-10 max-w-[920px]">
        <TripleList rows={list} />
      </section>

      <NextStepBar gate={gate} />
    </div>
  );
}
