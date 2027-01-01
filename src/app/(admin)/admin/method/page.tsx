import { requireSuperAdmin } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { savePrompt, saveFixedText } from "./actions";
import { PROFILE_ITEMS } from "@/lib/profileItems";
import { NOT_READY } from "@/lib/stages";
import { ClearQuery } from "@/components/ClearQuery";
import { ResultForm } from "@/components/ResultForm";
import { RecordLoadFailed } from "@/components/LoadFailed";

/** 使っているプロンプトのキーと用途（本文は DB） */
const PROMPT_KEYS: { key: string; label: string }[] = [
  { key: "step0_summary", label: "STEP 0 御社の説明の下書き" },
  { key: "diverge", label: "STEP 1 提供価値・体験価値の下書き" },
  { key: "vague_check", label: "STEP 2 ふわっと診断（点検と言い直し案）" },
  { key: "brakes_draft", label: "STEP 3 お客様のブレーキの下書き" },
  { key: "counter_draft", label: "STEP 4 先回りの答えの下書き" },
  { key: "because_draft", label: "STEP 5 なぜなら（根拠）の下書き" },
  { key: "litmus_draft", label: "STEP 6 選ばれる理由を見極める（AIの仮判定）" },
  { key: "evidence_draft", label: "STEP 7 証拠の候補探し" },
];
const FIXED_KEYS: { key: string; label: string; stage?: string }[] = [
  { key: "round1_intro", label: "STEP 1 冒頭の固定文（提供価値／体験価値の書き方）", stage: "diverge" },
  { key: "round2_brakes_intro", label: "STEP 3 冒頭の固定文（4つの不）", stage: "brakes" },
  { key: "round2_counter_intro", label: "STEP 4 冒頭の固定文", stage: "counter" },
  { key: "round2_trust_intro", label: "STEP 5 冒頭の固定文", stage: "trust" },
  { key: "round2_litmus_intro", label: "STEP 6 冒頭の固定文", stage: "litmus" },
  { key: "round3_evidence_intro", label: "STEP 7 冒頭の固定文", stage: "evidence" },
  { key: "diag_intro", label: "適合診断 冒頭の説明（読み上げ用）" },
  ...["q1", "q2", "q3", "q4", "q5", "q6", "q7"].map((k, i) => ({ key: `diag_${k}`, label: `適合診断 問${i + 1}` })),
  { key: "diag_guide", label: "適合診断 各問で見ているもの・判定の手引き" },
  ...PROFILE_ITEMS.filter((i) => i.group === "B").map((i) => ({ key: `step0_${i.key}`, label: `STEP 0 問い：${i.label}` })),
];

export default async function MethodPage({ searchParams }: PageProps<"/admin/method">) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const err = typeof sp?.error === "string" ? sp.error : null;
  const notice = typeof sp?.notice === "string" ? sp.notice : null;
  const admin = createAdminClient();
  const [{ data: prompts, error: promptsErr }, { data: texts, error: textsErr }, { data: facets }, { count: techniques }] = await Promise.all([
    admin.from("method_prompts").select("key, version, body, is_active, created_at").order("key").order("version", { ascending: false }),
    admin.from("method_fixed_texts").select("key, body, updated_at"),
    admin.from("method_facets").select("facet, round"),
    admin.from("method_techniques").select("id", { count: "exact", head: true }),
  ]);
  const { data: principles } = await admin.from("method_principles").select("area, active");
  // 読めなかっただけのときに「未設定」と空の欄を出さない（書き込んで保存すると、前の文が置き換わるため）
  if (promptsErr || textsErr) console.error("admin/method load", promptsErr?.code, textsErr?.code);
  const active = new Map((prompts ?? []).filter((p) => p.is_active).reverse().map((p) => [p.key, p])); // 有効な版が2つ残っているときは、AIが使う新しいほうを出す（一覧は新しい順。後から入れたものが残る）
  const versions = (key: string) => (prompts ?? []).filter((p) => p.key === key).length;
  const fixed = new Map((texts ?? []).map((t) => [t.key, t]));
  const ta = "w-full border-b hairline py-2 text-sm font-mono leading-relaxed";

  return (
    <div>
      <h1 className="serif text-[28px] leading-tight">メソッド資産</h1>
      <p className="text-sm text-ink-2 mt-2 max-w-[40em]">サーバ側だけで使う資産。顧客画面・顧客向けAPI・リポジトリには出ません。ここで直すと次のAI呼び出しから効きます（プロンプトは版が残ります）。</p>
      <ClearQuery keys={["error", "notice"]} />
      {err && <p className="mt-4 rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-sm max-w-[44em]">{err}</p>}
      {notice && <p className="mt-4 rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-sm max-w-[44em]">{notice}</p>}

      <section className="mt-10 space-y-10">
        <h2 className="serif text-[18px]">AIへの指示文（プロンプト）</h2>
        {promptsErr && <RecordLoadFailed what="指示文" />}
        {!promptsErr && PROMPT_KEYS.map(({ key, label }) => (
          <form key={key} action={savePrompt} className="max-w-[820px]">
            <input type="hidden" name="key" value={key} />
            <p className="text-sm">{label} <span className="num text-[11px] text-ink-3 ml-2">{key} · v{active.get(key)?.version ?? 0}{versions(key) ? `（${versions(key)}版）` : "（未設定）"}</span></p>
            <textarea name="body" defaultValue={active.get(key)?.body ?? ""} rows={14} className={ta + " mt-2"} placeholder="未設定。共通ルール（架空の数値を作らない／出典を明かさない等）はコード側に固定されているので、ここには用途ごとの指示だけ" />
            <button className="btn-text mt-2 -ml-1.5" type="submit">新しい版として保存して有効化</button>
          </form>
        ))}
      </section>

      <section className="mt-16 space-y-8">
        <h2 className="serif text-[18px]">固定文・問い</h2>
        {textsErr && <RecordLoadFailed what="固定文・問い" />}
        {!textsErr && FIXED_KEYS.filter((f) => !(f.stage && NOT_READY.has(f.stage))).map(({ key, label }) => (
          <ResultForm key={`${key}-${fixed.has(key)}`} action={saveFixedText} className="max-w-[820px]">
            <input type="hidden" name="key" value={key} />
            <p className="text-sm">{label} <span className="num text-[11px] text-ink-3 ml-2">{key}{fixed.get(key) ? "" : "（未設定）"}</span></p>
            <textarea name="body" defaultValue={fixed.get(key)?.body ?? ""} rows={key.startsWith("step0_b") || /^diag_q\d$/.test(key) ? 2 : 5} className={ta + " mt-2"} required />
            <button className="btn-text mt-2 -ml-1.5" type="submit">保存</button>
            {fixed.has(key) && <button className="btn-text mt-2 text-xs text-ink-3" type="submit" name="delete" value="1" formNoValidate data-confirm="この固定文を消します（お客様の画面から消えます）。よろしいですか？">消す</button>}
          </ResultForm>
        ))}
        {!textsErr && <details className="max-w-[820px] text-ink-3">
          <summary className="text-sm cursor-pointer">画面が準備中の段階の固定文（いまは顧客画面に出ません）</summary>
          <div className="mt-4 space-y-8">
            {FIXED_KEYS.filter((f) => f.stage && NOT_READY.has(f.stage)).map(({ key, label }) => (
              <ResultForm key={`${key}-${fixed.has(key)}`} action={saveFixedText}>
                <input type="hidden" name="key" value={key} />
                <p className="text-sm">{label} <span className="text-[11px] ml-1">準備中</span> <span className="num text-[11px] ml-2">{key}{fixed.get(key) ? "" : "（未設定）"}</span></p>
                <textarea name="body" defaultValue={fixed.get(key)?.body ?? ""} rows={5} className={ta + " mt-2"} required />
                <button className="btn-text mt-2 -ml-1.5" type="submit">保存（画面ができたら使われます）</button>
                {fixed.has(key) && <button className="btn-text mt-2 text-xs text-ink-3" type="submit" name="delete" value="1" formNoValidate data-confirm="この固定文を消します（お客様の画面から消えます）。よろしいですか？">消す</button>}
              </ResultForm>
            ))}
          </div>
        </details>}
      </section>

      <dl className="mt-16 text-sm space-y-2 text-ink-2">
        <div><dt className="inline text-xs text-ink-3">面の問い　</dt><dd className="inline num">{(facets ?? []).length}件（SQLで管理）</dd></div>
        <div><dt className="inline text-xs text-ink-3">判断基準（出典の原則）　</dt><dd className="inline num">{(principles ?? []).filter((p) => p.active).length}件（SQLで管理。問い・判定・裏づけの原則をAIに渡す。ブレーキ・展開・面談は画面ができたら使う）</dd></div>
        <div><dt className="inline text-xs text-ink-3">行動喚起の手法　</dt><dd className="inline num">{techniques ?? 0}件（SQLで管理。kind=because は STEP 5 の根拠の作り方）</dd></div>
      </dl>
    </div>
  );
}
