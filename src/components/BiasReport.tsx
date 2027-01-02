import Link from "next/link";
import { FACETS } from "@/lib/facets";

type Row = { facet: string | null; target: string | null; value_raw: string | null; experience_value_v1: string | null };

/**
 * 体験価値に出てくる、お客様の気持ちの語。ひらがな書き（「うれしい」「ホッと」）や「心強い」「心配が」も拾う（拾わないと、気持ちを書いた組まで「機能寄り」と数える）。
 * 「不安定」「顧客満足度」「喜多方」「前向き駐車」は気持ちではないので除く
 */
const FEELING = /安心|安堵|[嬉喜](?!多方)|うれし|よろこ[びば]|誇[りられる]|楽し|[ほホ][っッ]と|解放|自信|[ワわ][クく][ワわ][クく]|気持ち|気が(?:楽|軽|休)|気楽|心強|心配|心地|不安(?!定)|ストレス|負担が|頼もし|頼りに|悩[みまむん]|迷い|迷わ|焦[りら]|怖[いがく]|(?:^|[^重中都核良遠])心が(?:軽|温|躍|落ち着|安ら|和)|落ち着いて|落ち着[けく](?!ま)|救われ|納得|(?:^|[^客])満足(?!度|のいく)|前向き(?!駐)/;

/**
 * 偏り診断（AI不要）。7つの面・機能/情緒・誰向け・重複を集計し、一文で指摘する。
 * 情緒側の判定は「面が情緒的側面」または体験価値に気持ちの語があるか、の簡易ルール。
 */
export function BiasReport({ rows, setAside = [] }: { rows: Row[]; /** 保留・却下にした組（数には入れない） */ setAside?: { facet: string | null }[] }) {
  const n = rows.length;
  if (n === 0) return null;
  const byFacet = FACETS.map((f) => ({ ...f, n: rows.filter((r) => r.facet === f.key).length }));
  const top = [...byFacet].sort((a, b) => b.n - a.n)[0];
  const empty = byFacet.filter((f) => f.n === 0);
  // 保留の組しか無い面は、STEP 1 では組があると数える（却下の組も、STEP 1 の一覧には出る）。「まだ0組」だけだと、書いた組が消えたように見える
  const asideOnly = empty.filter((f) => setAside.some((r) => r.facet === f.key));
  const thin = byFacet.filter((f) => f.n > 0 && f.n / n < 0.08);
  // 体験価値が空の行は、機能寄りか情緒寄りかを決められない（機能寄りに数えると「気持ちの変化を書いた組が少なめ」と出てしまう）
  const written = rows.filter((r) => r.experience_value_v1?.trim());
  const blank = n - written.length;
  const emo = written.filter((r) => r.facet === "emotional" || FEELING.test(r.experience_value_v1 ?? "")).length;
  const targets = new Map<string, number>();
  rows.forEach((r) => { const t = (r.target ?? "").trim(); targets.set(t, (targets.get(t) ?? 0) + 1); });
  const noTarget = targets.get("") ?? 0;
  const dup = (() => {
    const seen = new Map<string, number>();
    rows.forEach((r) => { const k = (r.value_raw ?? "").replace(/\s/g, ""); if (k) seen.set(k, (seen.get(k) ?? 0) + 1); });
    return [...seen.values()].filter((c) => c > 1).length;
  })();

  const lines: { text: string; href?: string; linkLabel?: string; /** どうすればよいか（編集できるときだけ出す） */ how?: string; warn: boolean }[] = [];
  if (top.n / n >= 0.5) lines.push({ text: `「${top.label}」に${Math.round((top.n / n) * 100)}%が集中しています。`, warn: true });
  else lines.push({ text: `面の偏りは大きくありません（最多は「${top.label}」${Math.round((top.n / n) * 100)}%）。`, warn: false });
  if (empty.length) lines.push({ text: `使っている組が0の面：${empty.map((f) => f.label).join("・")}。`, href: `/sheet/diverge?facet=${empty[0].key}`, linkLabel: `「${empty[0].label}」の問いを開く`, warn: true }); // 名前を挙げた面（先頭）の問いを開く
  if (thin.length) lines.push({ text: `薄い面：${thin.map((f) => `${f.label}（${f.n}）`).join("・")}。`, href: `/sheet/diverge?facet=${thin[0].key}`, linkLabel: `「${thin[0].label}」の問いを開く`, warn: true });
  if (written.length) lines.push({ text: `機能寄り ${written.length - emo}組／情緒寄り ${emo}組。${emo / written.length < 0.25 ? "お客様の気持ちの変化を書いた組が少なめです。" : ""}`, warn: emo / written.length < 0.25 });
  if (blank) lines.push({ text: `体験価値が空の行が${blank}行あります。体験価値を書くまで、20組・30組の数には入りません。`, how: "STEP 1 で、その行の「直す」から書けます。", warn: true });
  if (noTarget / n > 0.6) lines.push({ text: `「誰向け」が空の組が${noTarget}組。相手を決めると言葉が具体的になります。`, how: "これから組を足すときに、STEP 1 の「誰向け（任意）」の欄へ書いてください。", warn: true });
  if (dup) lines.push({ text: `同じ提供価値の組が${dup}通りあります（体験価値違い）。統合のときに束ねます。`, warn: false });

  return (
    <section>
      <h2 className="serif text-[20px]">偏り診断</h2>
      {setAside.length > 0 && <p className="text-[12px] text-ink-3 mt-1 max-w-[40em]">いま使っている <span className="num">{n}</span> 組{blank > 0 ? `（体験価値が空の行${blank}行を含みます）` : ""}で数えています。保留・却下にした <span className="num">{setAside.length}</span> 組は入れていません{asideOnly.length > 0 ? `（${asideOnly.map((f) => `「${f.label}」`).join("・")}には、保留・却下の組だけがあります）` : ""}。</p>}
      <div className="mt-3 flex gap-3 items-end">
        {byFacet.map((f) => (
          <div key={f.key} className="flex flex-col items-center w-12" title={`${f.label} ${f.n}組`}>
            <span className="num text-[11px] text-ink-2">{f.n}</span>
            <div className="w-2.5 bg-hair rounded-sm overflow-hidden flex items-end" style={{ height: 40 }}>
              <div className={f.n ? "w-full bg-navy" : "w-full"} style={{ height: `${Math.round((f.n / Math.max(...byFacet.map((x) => x.n), 1)) * 100)}%` }} />
            </div>
            <span className={`text-[10px] text-center leading-tight mt-1 ${f.n === 0 ? "text-warm" : "text-ink-3"}`}>{f.short}</span>
          </div>
        ))}
      </div>
      <ul className="mt-4 space-y-1.5 text-sm max-w-[40em]">
        {lines.map((l, i) => (
          <li key={i} className={l.warn ? "text-ink" : "text-ink-2"}>
            {l.warn && <span className="inline-block w-1.5 h-1.5 rounded-full bg-warm mr-2 align-middle" />}
            {l.text}
            {l.how && <span data-edit>{l.how}<Link href="/sheet/diverge" className="ml-2 text-navy underline underline-offset-4">STEP 1 を開く</Link></span>}
            {l.href && <Link href={l.href} className="ml-2 text-navy underline underline-offset-4">{l.linkLabel ?? "その面の問いを開く"}</Link>}
          </li>
        ))}
      </ul>
    </section>
  );
}
