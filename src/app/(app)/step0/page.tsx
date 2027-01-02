import { ClosedStage } from "@/components/ClosedStage";
import { STAGES, isStageOpen } from "@/lib/stages";
import { ExportButton } from "@/components/ExportButton";
import { NextStepBar } from "@/components/NextStepBar";
import { StepGuide } from "@/components/StepGuide";
import { stepGate } from "@/lib/gates";
import { loadGateCtx } from "@/server/gates";
import { requireCustomer, isMember } from "@/lib/session";
import { addUrl, addText, removeDocument, getUsage, addCompetitor, removeCompetitor } from "./actions";
import { ResultForm } from "@/components/ResultForm";
import { KeepForm } from "@/components/KeepForm";
import { DirectUploadForm } from "@/components/DirectUploadForm";
import { LIMITS } from "@/lib/limits";
import { requestProfileDraft, reviewProfileItem } from "./actions";
import { ProfileItems } from "@/components/ProfileItems";
import { loadBQuestions } from "@/server/profile";
import { loadUnreadDocIds } from "@/server/extract";
import { lastAiError, lastProfileNotice } from "@/server/aiGuard";
import { AiNotice } from "@/components/AiNotice";
import { LoadFailedNote } from "@/components/LoadFailed";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 300; // AIの下書き（資料・URLの読み込みを含む）が画面側の待ち時間より先に打ち切られないように

const KIND_LABEL: Record<string, string> = {
  brochure: "会社案内・製品パンフ", sales_deck: "営業資料", website: "Webサイト", recruit: "採用ページ",
  exhibition: "展示会資料", testimonial: "顧客の声", presentation: "過去のプレゼン", diagnosis_memo: "診断メモ", other: "その他",
};
const fmtSize = (n?: number | null) => (n ? (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`) : "");
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" });

const DOCS_LINK = { href: "#docs", label: "登録した資料を見る" };

export default async function Page() {
  const { supabase, company, user, profile } = await requireCustomer();
  if (!isStageOpen(STAGES.find((x) => x.key === "step0")!, company.status)) return <ClosedStage stageKey="step0" status={company.status} />;
  const [{ data: docs, error: docsErr }, ctx, { data: items, error: itemsErr }, { data: summary }, bq, compRes] = await Promise.all([
    supabase.from("company_documents").select("id, kind, title, storage_path, url, text_content, mime_type, size_bytes, created_at").eq("company_id", company.id).order("created_at", { ascending: false }),
    loadGateCtx(supabase, company.id, company.status),
    supabase.from("profile_items").select("key, draft, value, status, tag, source").eq("company_id", company.id),
    supabase.from("company_profile_summary").select("q1_before").eq("company_id", company.id).maybeSingle(),
    loadBQuestions().catch(() => null), // 理由は読んだ側でログに残している
    supabase.from("competitors").select("id, name, product, website, is_reference, created_at").eq("company_id", company.id).order("is_reference").order("created_at"),
  ]);
  const competitors = compRes.data ?? [];
  // 読めなかっただけのときに「まだ資料がありません」「未回答」と出さない（入れたものが消えたように見えるため）
  if (docsErr || itemsErr) console.error("step0 load", docsErr?.code, itemsErr?.code);
  // AIが一度でも下書きを作ったか。御社が書いただけの項目（直す・問いへの回答）は数えない（AIが資料を読んでいないのに「資料に見つかりませんでした」「作り直す」と出さないため）。
  // AIの下書き作りは、見つからなかった項目も「空」の行として残すので、空の行があればAIが作ったあとと分かる
  const drafted = (items ?? []).some((i) => i.status === "empty" || i.source !== "御社が書いた文");
  // 適合診断の記録（ベレネッツが聞き取った内容）があれば、資料が無くても下書きを作れる。中身はお客様に見せず、有無だけ見る
  const { count: intakeCount } = await createAdminClient().from("diagnosis_intakes").select("company_id", { count: "exact", head: true }).eq("company_id", company.id);
  const hasIntake = (intakeCount ?? 0) > 0;
  const aiErr = await lastAiError(supabase, company.id, "profile.draft");
  // 下書き作りが終わったことを、ボタンのそばに出す（エラー文が出ているときは出さない）
  const draftDone = aiErr ? null : await lastProfileNotice(supabase, company.id, user.id);
  // 最後に終わった下書き作りが始まった時刻。それより前に登録したのに文字が入っていない資料は「AIが読めなかった」と分かる
  // （始めた時刻だけを基準にすると、作っている最中や時間切れの回で、まだ読んでいない資料まで「読めなかった」と出てしまう）
  const { data: runs } = await supabase.from("activity_log").select("event, created_at").eq("company_id", company.id).in("event", ["profile.draft.start", "profile.draft.done"]).order("created_at", { ascending: false }).limit(20);
  const doneAt = (runs ?? []).findIndex((r) => r.event === "profile.draft.done");
  const readAt = doneAt < 0 ? null : (runs ?? []).slice(doneAt + 1).find((r) => r.event === "profile.draft.start")?.created_at ?? null;
  const isImage = (d: { storage_path: string | null; mime_type: string | null }) => !!d.storage_path && String(d.mime_type ?? "").startsWith("image/");
  // 下書きを作ったあとに足した資料は、STEP 1 以降でAIに頼むときに読む。そのとき読めなかった記録も見る（記録を見ないと、材料に入っていないことがどこにも出ない）
  const unreadIds = await loadUnreadDocIds(company.id);
  const unread = (d: { id: string; storage_path: string | null; url: string | null; text_content: string | null; mime_type: string | null; created_at: string }) =>
    (!!d.storage_path || !!d.url) && !isImage(d) && !d.text_content && (unreadIds.has(d.id) || (!!readAt && new Date(d.created_at).getTime() < new Date(readAt).getTime()));
  const unreadDocs = (docs ?? []).filter(unread);
  const anyUnread = unreadDocs.length > 0;
  const gate = stepGate("step0", ctx);
  const u = await getUsage();
  // 数を読めなかったときは、件数の案内を出さない（「あと20件」と違う数を出さないため）。上限は、登録するときにサーバでもう一度確かめる
  const left = u ? { files: LIMITS.files - u.files, urls: LIMITS.urls - u.urls, texts: LIMITS.texts - u.texts } : { files: 1, urls: 1, texts: 1 };
  const MB = 1024 * 1024;
  const mbLeft = Math.max(0, (LIMITS.totalBytes - (u?.bytes ?? 0)) / MB);
  const full = (n: number) => n <= 0;
  const kindSelect = (initial: string) => (
    <label className="block">
      <span className="text-[11px] text-ink-3">資料の種類（近いものを1つ）</span>
      <select name="kind" className="block max-w-full border-b hairline py-2 text-sm" defaultValue={initial}>
        {Object.entries(KIND_LABEL).filter(([k]) => k !== "diagnosis_memo").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  );

  return (
    <div>
      <h1 className="serif text-[28px] leading-tight">会社を知る</h1>
      <StepGuide stageKey="step0" />
      <div className="mt-3"><ExportButton stageKey="step0" /></div>

      <section className="mt-10 grid gap-10 md:grid-cols-3">
        <div className="space-y-3">
          <p className="serif text-[16px]">ファイルを上げる</p>
          {u && <p className={`text-[12px] num ${full(left.files) || mbLeft < 1 ? "text-warm" : "text-ink-3"}`}>{full(left.files) ? "上限の20件に達しています。取り下げてから上げてください。" : `あと ${left.files} 件・${mbLeft.toFixed(0)} MB 上げられます`}</p>}
          <DirectUploadForm disabled={full(left.files) || mbLeft < 0.01} kindSelect={kindSelect("brochure")} accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain" />
        </div>

        <KeepForm noticeLink={DOCS_LINK} action={addUrl} className="space-y-3">
          <p className="serif text-[16px]">URLを登録する</p>
          <p className="text-[12px] text-ink-3">Webサイト・採用ページ・レビューページなど。</p>
          {u && <p className={`text-[12px] num ${full(left.urls) ? "text-warm" : "text-ink-3"}`}>{full(left.urls) ? "上限の20件に達しています。" : `あと ${left.urls} 件`}</p>}
          <input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} name="url" required placeholder="https://" className="block w-full border-b hairline py-2 text-sm num" />
          <input name="title" placeholder="名前（空ならURL）" className="block w-full border-b hairline py-2 text-sm" />
          {kindSelect("website")}
          <button className="btn-primary block" type="submit" disabled={full(left.urls)}>登録する</button>
        </KeepForm>

        <KeepForm noticeLink={DOCS_LINK} action={addText} className="space-y-3">
          <p className="serif text-[16px]">テキストを貼る</p>
          <p className="text-[12px] text-ink-3">議事録・営業トーク・社内メモなど、そのまま貼り付け。1件5万字まで（長いものは分けて貼ってください）。</p>
          {u && <p className={`text-[12px] num ${full(left.texts) ? "text-warm" : "text-ink-3"}`}>{full(left.texts) ? "上限の20件に達しています。" : `あと ${left.texts} 件`}</p>}
          <input name="title" placeholder="名前（空なら冒頭30字）" className="block w-full border-b hairline py-2 text-sm" />
          <textarea name="text" required rows={5} placeholder="ここに貼り付け" className="block w-full border-b hairline py-2 text-sm" />
          {kindSelect("other")}
          <button className="btn-primary block" type="submit" disabled={full(left.texts)}>登録する</button>
        </KeepForm>
      </section>

      <p className="mt-8 rounded-[var(--radius)] bg-warm-soft px-5 py-4 text-[13px] text-ink-2 max-w-[44em] leading-relaxed">
        <span className="font-semibold text-warm">上げないもの：</span>決算書・税務情報・顧客リスト・契約書・給与や人事の情報。これらは提供価値づくりに使いません。
      </p>

      <section id="docs" className="mt-12 scroll-mt-20 md:scroll-mt-6">
        <h2 className="serif text-[18px]">登録した資料 <span className="num text-ink-3 text-[14px]">{docsErr ? "—" : docs?.length ?? 0}</span></h2>
        {u && <p className="text-[12px] text-ink-3 mt-1 num">ファイル {u.files}/{LIMITS.files}（{(u.bytes / MB).toFixed(0)}/{Math.round(LIMITS.totalBytes / MB)} MB）・URL {u.urls}/{LIMITS.urls}・テキスト {u.texts}/{LIMITS.texts}</p>}
        {docsErr ? <LoadFailedNote className="mt-3" what="資料" /> : !docs?.length ? (
          <p className="text-sm text-ink-2 mt-3">まだ資料がありません。まず会社案内かWebサイトを1つ上げると、AIが御社の説明の下書きを作れます。</p>
        ) : (
          <ul className="mt-3 divide-y divide-hair">
            {docs.map((d) => (
              <li key={d.id} className="py-3 flex flex-wrap sm:flex-nowrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="text-[11px] text-ink-3 sm:w-28 shrink-0">{KIND_LABEL[d.kind] ?? d.kind}</span>
                <span className="basis-full sm:basis-auto sm:flex-1 min-w-0 truncate order-first sm:order-none">
                  {d.storage_path ? <a href={`/api/documents/${d.id}`} target="_blank" rel="noopener" className="underline underline-offset-4">{d.title}</a>
                    : d.url ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{d.title} ↗</a>
                    : <span title={d.text_content?.slice(0, 200)}>{d.title}</span>}
                </span>
                <span className="num text-[11px] text-ink-3 shrink-0">{d.storage_path ? fmtSize(d.size_bytes) : d.url ? "URL" : `テキスト ${d.text_content?.length ?? 0}字`}</span>
                {isImage(d) ? <span className="text-[11px] text-ink-3 shrink-0">画像（AIは読みません）</span> : unread(d) ? <span className="text-[11px] text-warm shrink-0">AIは文字を読み取れませんでした</span> : null}
                <span className="num text-[11px] text-ink-3 shrink-0">{fmtDate(d.created_at)}</span>
                <ResultForm action={removeDocument} adminOnly><input type="hidden" name="id" value={d.id} /><button className="btn-text" type="submit" data-confirm={`「${d.title}」を取り下げます。登録した資料は消え、元に戻せません。よろしいですか？`}>取り下げ</button></ResultForm>
              </li>
            ))}
          </ul>
        )}
        {anyUnread && <p className="text-[12px] text-ink-2 mt-2 max-w-[44em]">「読み取れませんでした」と出ている資料は、下書きに使われていません。その文章を上の「テキストを貼る」に貼ると使えます。</p>}
      </section>

      <section className="mt-14">
        <h2 className="serif text-[18px]">競合他社 <span className="num text-ink-3 text-[14px]">{compRes.error ? "—" : competitors.filter((c) => !c.is_reference).length}/3</span></h2>
        <p className="text-sm text-ink-2 mt-1 max-w-[40em]">お客様が御社と比べる相手を、最大3社。加えて「こうなりたい」参考の会社を1社入れられます。AIが「競合の弱みの裏返し」や競合比較の材料に使います。会社名だけでも構いません。</p>
        {compRes.error && <p className="text-[12px] text-warm mt-2">競合の一覧を読み込めませんでした。時間をおいて開き直してください。</p>}
        {competitors.length > 0 && (
          <ul className="mt-3 divide-y divide-hair">
            {competitors.map((c) => (
              <li key={c.id} className="py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="text-[11px] text-ink-3 w-10 shrink-0">{c.is_reference ? "参考" : "競合"}</span>
                <span className="font-medium">{c.name}</span>
                {c.product && <span className="text-ink-2">{c.product}</span>}
                {c.website && <a href={c.website} target="_blank" rel="noopener noreferrer" className="num text-[12px] underline underline-offset-4 break-all">{c.website.replace(/^https?:\/\//, "")} ↗</a>}
                <ResultForm action={removeCompetitor} adminOnly className="ml-auto"><input type="hidden" name="id" value={c.id} /><button className="btn-text text-xs" type="submit" data-confirm={`「${c.name}」を一覧から外します。使うときは、もう一度入れていただくことになります。よろしいですか？`}>外す</button></ResultForm>
              </li>
            ))}
          </ul>
        )}
        {(
          <KeepForm noticeClassName="sm:col-span-full" action={addCompetitor} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_1.2fr_auto_auto] items-end max-w-[900px]">
            <label className="block"><span className="text-[11px] text-ink-3">会社名（必須）</span><input name="name" required className="block w-full border-b hairline py-2 text-sm" placeholder="例：サンプル工業" /></label>
            <label className="block"><span className="text-[11px] text-ink-3">商品・サービス名</span><input name="product" className="block w-full border-b hairline py-2 text-sm" placeholder="例：ハヤブサ加工" /></label>
            <label className="block"><span className="text-[11px] text-ink-3">URL</span><input name="website" className="block w-full border-b hairline py-2 text-sm num" placeholder="https://…" /></label>
            <label className="flex items-center gap-1.5 text-[12px] text-ink-2 whitespace-nowrap pb-2"><input type="checkbox" name="is_reference" value="1" className="size-4" />参考の会社</label>
            <button className="btn-primary" type="submit">追加</button>
          </KeepForm>
        )}
      </section>

      <section id="profile" className="mt-16 scroll-mt-20 md:scroll-mt-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="serif text-[22px]">御社の説明</h2>
            <p className="text-sm text-ink-2 mt-1 max-w-[40em]">上の資料をAIが読んで下書きします。<span data-admin-only>項目ごとに「直す／承認／保留」してください。一括承認はありません。</span><span data-member-only>違うところは、項目ごとの「直す」から修正案を出せます。承認・保留は、御社の担当者（主担当）が行います。</span></p>
          </div>
          <form action={requestProfileDraft} data-busy-timeout="300000" data-busy-label="AIが資料を読んで下書きを作っています。数分かかることがあります。このままお待ちください…">
            <button className="btn-primary" type="submit" disabled={!docsErr && !docs?.length && !hasIntake}>{drafted ? "資料から下書きを作り直す" : "資料から下書きを作る"}</button>
          </form>
        </div>
        {!docsErr && !docs?.length && !hasIntake && <p className="text-[12px] text-warm mt-2">まず資料を1つ以上登録してください。</p>}
        <AiNotice message={aiErr} />
        {draftDone && <p role="status" className="mt-3 rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] text-ink leading-relaxed max-w-[40em] whitespace-pre-line break-words">{draftDone}</p>}
        {/* 「下書きを入れました」だけだと、登録したWebサイトなども使われたと思える。一覧の印は画面のずっと上にあり、スマホでは見えない */}
        {draftDone && anyUnread && <p className="mt-2 text-[13px] text-warm leading-relaxed max-w-[40em] break-words">次の資料は、AIが文字を読み取れなかったため、下書きに使っていません：{unreadDocs.slice(0, 3).map((d) => `「${[...d.title].length > 40 ? `${[...d.title].slice(0, 40).join("")}…` : d.title}」`).join("")}{unreadDocs.length > 3 ? ` ほか${unreadDocs.length - 3}件` : ""}。その文章を「テキストを貼る」で登録してから、下書きを作り直すと使えます。<a href="#docs" className="ml-1 underline underline-offset-4 whitespace-nowrap">登録した資料を見る</a></p>}
        {drafted && <p className="text-[12px] text-ink-3 mt-2">作り直しても、承認済み・直した・保留の項目と、「戻す」で直し中の御社の文は変わりません。画像の資料は読めないので、文字はテキストで貼ってください。</p>}
        <div className="mt-6 max-w-[880px]">
          {itemsErr ? <LoadFailedNote what="説明" /> : <ProfileItems items={items ?? []} bq={bq ?? {}} bqFailed={!bq} oneLiner={summary?.q1_before ?? null} review={reviewProfileItem} drafted={!!drafted} member={isMember(profile)} />}
        </div>
      </section>

      <NextStepBar gate={gate} />
    </div>
  );
}
