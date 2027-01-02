import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { isOwnDocPath, MAX, q } from "@/lib/limits";
import { decodeText, declaredCharsets, storable } from "@/server/textDecode";

const MAX_PER_DOC = MAX.pasted; // 「テキストを貼る」の1件の上限と同じ（登録できた文を、ここで黙って落とさない）

/** 文の先頭から、最後の「閉じ」（close）までだけを置き換える。閉じていない「<」が何万個もあるページで、置き換えのたびに末尾まで探し直して処理が止まるのを防ぐ（結果は全体を置き換えたときと同じ） */
function replaceClosed(s: string, close: RegExp, open: RegExp): string {
  let end = 0;
  for (const m of s.matchAll(close)) end = m.index + m[0].length;
  return s.slice(0, end).replace(open, " ") + s.slice(end);
}

const ENTITY: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", times: "×", yen: "¥", copy: "©", reg: "®", trade: "™" };
/** 「&amp;」「&#8211;」「&#x3042;」の形で書かれた文字を、ふつうの文字に戻す（「5&#8211;10年」のまま、御社の数字や言葉としてAIに渡さない）。知らない名前・文字にならない番号はそのまま残す */
function entity(m: string, dec?: string, hex?: string, name?: string): string {
  if (name) return Object.hasOwn(ENTITY, name.toLowerCase()) ? ENTITY[name.toLowerCase()] : m;
  const n = dec ? Number(dec) : parseInt(hex ?? "", 16);
  if (n === 0xa0 || n === 9 || n === 10 || n === 13) return " ";
  return n < 0x20 || (n >= 0x7f && n < 0xa0) || (n >= 0xd800 && n <= 0xdfff) || n > 0x10ffff ? m : String.fromCodePoint(n);
}

/** HTML → テキスト（雑でよい。見出しと本文が残れば足りる） */
function htmlToText(html: string) {
  const body = replaceClosed(replaceClosed(html, /<\/script>/gi, /<script[\s\S]*?<\/script>/gi), /<\/style>/gi, /<style[\s\S]*?<\/style>/gi);
  // ページに出していない文（コメントにして残した古い実績・価格など）は、御社のいまの事実としてAIに渡さない
  const visible = replaceClosed(body, /--!?>/g, /<!--(?:-?>|[\s\S]*?--!?>)/g);
  return replaceClosed(visible.replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n"), />/g, /<[^>]+>/g)
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,8}));/gi, entity)
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

const MAX_FETCH_BYTES = 8 * 1024 * 1024;

/** 社内向け・予約済みのアドレスか */
function priv(ip: string, fam: number) {
    if (fam === 6) {
      const x = ip.toLowerCase();
      // ::1／未指定／ULA(fc00::/7)／リンクローカル(fe80::/10)／IPv4射影／NAT64(64:ff9b::/96)／マルチキャスト(ff00::/8)
      return x === "::1" || x === "::" || x.startsWith("fc") || x.startsWith("fd") || /^fe[89ab]/.test(x) || x.startsWith("::ffff:") || x.startsWith("64:ff9b:") || x.startsWith("ff");
    }
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
      || (a === 198 && (b === 18 || b === 19)) // ベンチマーク用 198.18.0.0/15
      || (a === 192 && b === 0)                // 192.0.0.0/24・192.0.2.0/24
      || a >= 224;                              // マルチキャスト・予約（224.0.0.0 以上）
  }

/** 社内ネットワーク・メタデータ等に向くURLを拒否する（SSRF対策） */
async function isPublicHttpUrl(url: string): Promise<boolean> {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  const { lookup } = await import("node:dns/promises");
  let addrs: { address: string; family: number }[];
  try { addrs = await lookup(host, { all: true }); } catch { return false; }
  return addrs.length > 0 && addrs.every((x) => !priv(x.address, x.family));
}


/**
 * 確かめたアドレスにだけ接続する GET（DNS rebinding 対策）。
 * 接続の直前の名前解決でも社内向けアドレスなら接続しない。fetch と同じ Response を返す。
 */
type Pinned = { status: number; headers: import("node:http").IncomingHttpHeaders; res: import("node:http").IncomingMessage };

async function pinnedGet(url: string, signal: AbortSignal): Promise<Pinned> {
  const u = new URL(url);
  const mod = u.protocol === "https:" ? await import("node:https") : await import("node:http");
  const dns = await import("node:dns");
  const lookup = ((host: string, opts: unknown, cb: (err: Error | null, address?: unknown, family?: number) => void) => {
    const o = (typeof opts === "object" && opts ? opts : {}) as { all?: boolean };
    dns.lookup(host, { all: true }, (err, addrs) => {
      if (err) return cb(err);
      const list = addrs as { address: string; family: number }[];
      if (!list.length || list.some((a) => priv(a.address, a.family))) return cb(new Error("blocked address"));
      return o.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
    });
  }) as unknown as typeof dns.lookup;
  return new Promise<Pinned>((resolve, reject) => {
    // 本文は自動では読み進めない（呼び出し側が読む分だけ受け取る＝相手が無限に送ってきてもメモリを食わない）
    const req = mod.request(u, { method: "GET", lookup, signal, headers: { "user-agent": "Mozilla/5.0 (compatible; reason-ai/1.0)", "accept-encoding": "identity" } }, (res) => {
      res.pause();
      resolve({ status: res.statusCode ?? 0, headers: res.headers, res });
    });
    req.on("error", reject);
    req.end();
  });
}

async function fetchUrlText(url: string) {
  if (!(await isPublicHttpUrl(url))) return "";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  const opened: Pinned[] = [];
  try {
    // 転送は自分でたどり、1回ごとに社内向けアドレスでないか確かめる（最大3回）
    let cur = url;
    let res: Pinned | null = null;
    for (let hop = 0; hop <= 3; hop++) {
      if (!(await isPublicHttpUrl(cur))) return "";
      res = await pinnedGet(cur, ctrl.signal);
      opened.push(res);
      const loc = res.headers.location;
      if (res.status >= 300 && res.status < 400 && loc) {
        res.res.destroy(); // 転送元の本文は読まずに閉じる
        cur = new URL(loc, cur).toString();
        res = null;
        continue;
      }
      break;
    }
    if (!res || res.status < 200 || res.status >= 300) return "";
    const len = Number(res.headers["content-length"] ?? 0);
    if (len > MAX_FETCH_BYTES) return "";
    // 少しずつ読んで上限を超えたら打ち切る（全部メモリに載せてから測らない）
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const c of res.res) {
      const b = c as Buffer;
      total += b.length;
      if (total > MAX_FETCH_BYTES) return "";
      chunks.push(b);
    }
    const buf = Buffer.concat(chunks);
    const ct = String(res.headers["content-type"] ?? "");
    // 種類の名乗りが無い・違うPDFもあるので、中身の先頭でも見分ける
    if (/pdf/i.test(ct) || buf.subarray(0, 5).toString("latin1") === "%PDF-") return (await pdfText(buf)).text;
    // 画像・Word・圧縮ファイルなどを文字として読まない（意味のない文字の並びが、資料としてAIに渡るため）。読めなかった資料として画面に出る
    if (ct && !/^\s*(text\/|application\/([\w.-]+\+)?(xml|json))/i.test(ct)) return "";
    // 古い日本語のサイトは UTF-8 ではない（Shift_JIS・EUC-JP）ことがあり、決め打ちで読むと文字化けしたままAIに渡る
    return htmlToText(decodeText(buf, declaredCharsets(ct, buf)));
  } catch {
    return "";
  } finally {
    clearTimeout(t);
    // どの経路で抜けても、開いた接続はすべて閉じる
    for (const o of opened) o.res.destroy();
    ctrl.abort();
  }
}

const MAX_PDF_PAGES = 200;
/** 読めなかったPDF（資料id → 時刻と理由） */
const PDF_FAILED = new Map<string, { at: number; error: string }>();
const MAX_DOCX_UNZIPPED = 60 * 1024 * 1024;
/**
 * Word の XML 部品（本文・スタイル・番号付けなど mammoth が読み込むもの）の要素数の上限。
 * mammoth の負荷はバイト数ではなく要素の数で決まる（細かい要素が詰まった 1MB で約150MB・1秒、8MB で約1.4GB）。
 * 普通の文書は数百ページでも十数万要素までなので、30万要素（mammoth で約400MB・約2秒）で止める。超えたら本文の取り出しだけを見送る（ファイルは保管）。
 */
const MAX_DOCX_XML_ELEMENTS = 300_000;
/**
 * XMLの要素の始まり（「<」の直後が英字・「/」・「?」・「!」）の数を数える。
 * mammoth は部品を名前でなく目次の参照でたどり、先頭に余計な文字があってもXMLとして読むため、
 * 部品の名前や先頭の文字では判断せず、すべての部品で数える。画像などのバイト列から数えられるのは約1/350で、
 * 40MBの画像でも約12万にとどまる。
 */
function countElements(u: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < u.length - 1; i++) {
    if (u[i] !== 0x3c) continue;
    const c = u[i + 1];
    // 英字・「_」・「:」・日本語など（UTF-8 の 0x80 以上）で始まる名前、閉じタグ「/」、宣言「?」「!」
    if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c >= 0x80 || c === 0x5f || c === 0x3a || c === 0x2f || c === 0x3f || c === 0x21) n++;
  }
  return n;
}


/**
 * Word(.docx) を mammoth に渡す前の安全確認（zip爆弾対策）。
 * mammoth が中で使う jszip そのもの（同じ版）に zip を読ませ、jszip が「中身」として扱う項目それぞれの
 * 圧縮データを、jszip と同じ展開部品（pako・同じ版・同じ設定）で上限つきで実際に展開して数える。
 * 自前で zip を読まない・別の部品で展開しないので、読み方・展開のしかたの食い違いが起きない。
 * jszip は読み込みの時点では展開しない（必要になったときに展開する）ので、この確認自体は安全。
 * 未知の圧縮方式・展開エラー・上限超えは、すべて「読まない」（fail closed）。
 */
const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

async function docxSafeToOpen(buf: Buffer): Promise<{ ok: true } | { ok: false; reason: string }> {
  const bad = (reason: string) => ({ ok: false as const, reason });
  const BIG = "Wordファイルの中身が大きすぎるため、読み取りませんでした";
  // jszip に読ませる前に、jszip と同じ順番で目次をたどり、jszip が読み込みに使う量に上限をかける。
  // （jszip は申告の件数を無視し、署名が続くかぎり目次を読み込む。読み込みの時点でメモリと時間を使うので、ここで止める）
  {
    const FORMAT = "Wordファイルの形式を確かめられませんでした";
    const eocd = buf.lastIndexOf(EOCD_SIG); // jszip と同じく、最後に現れた終端（EOCD）を使う
    if (eocd < 0 || eocd + 22 > buf.length) return bad(FORMAT);
    const cdSize = buf.readUInt32LE(eocd + 12), cdOffset = buf.readUInt32LE(eocd + 16);
    // ZIP64 の印がある zip は扱わない（Word ファイルは使わない）
    if (buf.readUInt16LE(eocd + 4) === 0xffff || buf.readUInt16LE(eocd + 6) === 0xffff || buf.readUInt16LE(eocd + 8) === 0xffff
      || buf.readUInt16LE(eocd + 10) === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return bad(FORMAT);
    const extraBytes = eocd - (cdOffset + cdSize);
    if (extraBytes < 0) return bad(FORMAT);
    const zero = extraBytes; // jszip は先頭に余分なデータがあると、そのぶん読み始めの位置をずらす（reader.zero）
    let p = zero + cdOffset;
    let n = 0, extraSum = 0;
    while (p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50) {
      if (++n > 2000) return bad(FORMAT);
      const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
      const local = buf.readUInt32LE(p + 42);
      if (local === 0xffffffff) return bad(FORMAT);
      // 目次の補助情報（extra field）の合計：jszip は1つずつ読み込むので、極端に多いと読み込みにメモリを使う
      extraSum += extraLen;
      if (extraSum > 256 * 1024) return bad(FORMAT);
      // jszip が実際に読む各部品の先頭（ローカルヘッダ）の名前の長さ：長い名前を何度も読ませる細工を止める
      const lp = zero + local;
      if (lp + 30 > buf.length) return bad(FORMAT);
      if (buf.readUInt16LE(lp + 26) > 1024) return bad(FORMAT);
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (n === 0) return bad(FORMAT);
  }
  const JSZip = (await import("jszip")).default;
  const pakoMod = (await import("pako")) as unknown as { Inflate?: typeof import("pako").Inflate; default?: { Inflate: typeof import("pako").Inflate } };
  const PakoInflate = pakoMod.Inflate ?? pakoMod.default!.Inflate;
  let zip: InstanceType<typeof JSZip>;
  try { zip = await JSZip.loadAsync(buf); } catch { return bad("Wordファイルの形式を確かめられませんでした"); }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > 2000) return bad("Wordファイルの形式を確かめられませんでした");
  // 展開する前に、各部品の圧縮データの長さを合計する。重ならない部品の合計はファイル自体より大きくなり得ない。
  // ファイルより大きければ、同じ圧縮データを何度も指させている（何千回も展開させてCPUを使わせる細工）ので読まない
  {
    let compressed = 0;
    for (const f of entries) {
      const c = (f as unknown as { _data?: { compressedContent?: unknown } })._data?.compressedContent;
      if (c instanceof Uint8Array) compressed += c.length;
    }
    if (compressed > buf.length) return bad("Wordファイルの形式を確かめられませんでした");
  }
  let total = 0;
  let elements = 0;
  const TOO_COMPLEX = "Wordファイルの構造が細かすぎるため、本文を読み取りませんでした";
  for (const f of entries) {
    // jszip の内部（3.x の CompressedObject）：compression.magic と compressedContent（この範囲を mammoth も展開する）
    let raw = (f as unknown as { _data?: unknown })._data;
    // 中身が0バイトの部品は、jszip が「空の値（を返す Promise）」にしておき展開しない
    if (raw && typeof (raw as { then?: unknown }).then === "function") {
      const v = await (raw as Promise<unknown>);
      if (v === "" || (v instanceof Uint8Array && v.length === 0)) continue;
      return bad("Wordファイルの形式を確かめられませんでした");
    }
    if (raw === "") continue;
    raw = raw as unknown;
    const data = raw as { compression?: { magic?: string }; compressedContent?: unknown } | undefined;
    const magic = data?.compression?.magic;
    const content = data?.compressedContent;
    if (!(content instanceof Uint8Array)) return bad("Wordファイルの形式を確かめられませんでした");
    if (magic === "\x00\x00") { // 無圧縮
      total += content.length;
      if (total > MAX_DOCX_UNZIPPED) return bad(BIG);
      if ((elements += countElements(content)) > MAX_DOCX_XML_ELEMENTS) return bad(TOO_COMPLEX);
      continue;
    }
    if (magic !== "\x08\x00") return bad("対応していない圧縮方式のWordファイルです");
    // jszip（lib/flate.js）と同じ：raw で、データを少しずつ push(…, false)、最後に push([], true)
    let over = false;
    let complex = false;
    const inf = new PakoInflate({ raw: true });
    inf.onData = (chunk) => {
      total += chunk.length;
      if (total > MAX_DOCX_UNZIPPED) over = true;
      if ((elements += countElements(chunk)) > MAX_DOCX_XML_ELEMENTS) complex = true;
    };
    try {
      for (let i = 0; i < content.length && !over && !complex; i += 4096) inf.push(content.subarray(i, Math.min(i + 4096, content.length)), false);
      if (!over && !complex) inf.push([], true);
    } catch { return bad("Wordファイルを展開できませんでした"); }
    if (over) return bad(BIG);
    if (complex) return bad(TOO_COMPLEX);
    if (inf.err) return bad("Wordファイルを展開できませんでした");
  }
  return { ok: true };
}

export async function pdfText(buf: Buffer): Promise<{ text: string; error?: string }> {
  const r = await readPdf(buf);
  return { ...r, text: storable(r.text).trim() }; // PDFの文字には、保存できない文字（NUL）が混ざることがある
}

async function readPdf(buf: Buffer): Promise<{ text: string; error?: string }> {
  // ふだんは別スレッドで、時間とメモリを区切って読む（重いPDFでサーバ本体を止めない）
  const { extractPdfText } = await import("@/server/pdfWorker");
  const r = await extractPdfText(buf, MAX_PDF_PAGES);
  if ("text" in r) return r.pages ? { text: r.text, error: `先頭${MAX_PDF_PAGES}ページまで読みました（全${r.pages}ページ）` } : { text: r.text };
  if (r.error === "timeout") return { text: "", error: "PDFの読み取りに時間がかかりすぎたため、本文を取り出せませんでした（ページを減らすか、文字を選べるPDFにして上げ直すと読めることがあります）" };
  if (r.error === "failed") return { text: "", error: `PDFから文字を取り出せませんでした${r.detail ? `（${r.detail.slice(0, 120)}）` : ""}` };
  // 別スレッドが使えない環境だけ、これまでどおりサーバ本体で読む
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    // 何千ページもあるPDFで処理が止まらないよう、先頭 MAX_PDF_PAGES ページまで読む
    if (pdf.numPages <= MAX_PDF_PAGES) {
      const { text } = await extractText(pdf, { mergePages: true });
      return { text: (text ?? "").trim() };
    }
    const parts: string[] = [];
    for (let i = 1; i <= MAX_PDF_PAGES; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      parts.push(tc.items.map((it) => ("str" in it ? it.str : "")).join(" "));
    }
    return { text: parts.join("\n").trim(), error: `先頭${MAX_PDF_PAGES}ページまで読みました（全${pdf.numPages}ページ）` };
  } catch (e) {
    return { text: "", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 1つのファイルから文字を取り出す（面談メモなど）。テキスト（UTF-8 / Shift_JIS）・PDF・Word（.docx）。
 * 画像などは null（保管のみ）。
 */
export async function fileToText(buf: Buffer, name: string, type: string): Promise<{ text: string | null; error?: string }> {
  const lower = name.toLowerCase();
  if (type === "application/pdf" || lower.endsWith(".pdf")) {
    const r = await pdfText(buf);
    return { text: r.text || null, error: r.text ? undefined : r.error ?? "PDFから文字を取り出せませんでした" };
  }
  if (lower.endsWith(".docx") || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    try {
      // 展開すると巨大になるファイル（zip爆弾）を読まない：中身の展開後サイズを先に確かめる
      // 展開しても安全かを先に確かめる。少しでも怪しければ読まない（fail closed）
      const safe = await docxSafeToOpen(buf);
      if (!safe.ok) return { text: null, error: `${safe.reason}（ファイルは保管しました）` };
      // 本文の取り出しは別スレッドで、時間を区切って行う（重い文書でもサーバ本体は止まらない）
      const { extractDocxText } = await import("@/server/docxWorker");
      const r = await extractDocxText(buf);
      if ("error" in r) {
        return { text: null, error: r.error === "timeout"
          ? "Wordファイルの読み取りに時間がかかりすぎたため、本文を取り出せませんでした（ファイルは保管しました。PDFにして上げ直すと読めることがあります）"
          : "Wordファイルを読めませんでした（ファイルは保管しました）" };
      }
      return { text: storable(r.text).trim() || null };
    } catch (e) {
      return { text: null, error: "Wordファイルを読めませんでした：" + (e instanceof Error ? e.message : String(e)) };
    }
  }
  if (type.startsWith("text/") || /\.(txt|md|vtt|srt|csv|tsv)$/.test(lower)) {
    return { text: storable(decodeText(buf)).trim() || null };
  }
  return { text: null };
}

type Doc = { id: string; title: string; kind: string; storage_path: string | null; url: string | null; text_content: string | null; mime_type: string | null };

/**
 * 会社の資料をテキスト化して返す。抽出結果は company_documents.text_content にキャッシュ。
 * 画像は読まない（note に残す）。
 */
/** 同時に limit 件までで順に処理し、結果は元の順番で返す */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

export async function extractCompanyDocs(companyId: string, onlyIds?: string[]): Promise<{ docs: { title: string; kind: string; text: string; /** 1件の上限で切ったか */ cut: boolean }[]; skipped: string[]; errors: string[] }> {
  const admin = createAdminClient();
  const all = admin.from("company_documents").select("id, title, kind, storage_path, url, text_content, mime_type").eq("company_id", companyId);
  const { data, error } = await (onlyIds ? all.in("id", onlyIds) : all).order("created_at");
  // 一覧を読めなかったときは「資料が無い」ことにせず、失敗にする（資料を使わない下書きができたり、「文字を読み取れなかった」と出たりするため）
  if (error) throw new Error(`extract.docs: ${error.code}`);
  const out: { title: string; kind: string; text: string; cut: boolean }[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  // 資料・URLは4件ずつ並行して読む（URLが1件15秒で打ち切られても全体が積み上がらない。PDFを一度に開きすぎない。順番は登録順のまま）
  const results = await mapLimit((data ?? []) as Doc[], 4, async (d) => {
    const errs: string[] = [];
    // 自社のフォルダ以外のファイルは読まない（行の storage_path が書き換えられていても他社の資料に届かないように）
    if (d.storage_path && !isOwnDocPath(companyId, d.storage_path)) return { d, text: "", errs, foreign: true };
    let text = d.text_content ?? "";
    if (!text) {
      if (d.url) text = await fetchUrlText(d.url);
      else if (d.storage_path && d.mime_type === "application/pdf") {
        // 読めなかったPDFは、しばらく読み直さない（下書きのたびに重いPDFを開き直さない。同じサーバ内で1時間）
        const failedAt = PDF_FAILED.get(d.id);
        const { data: f, error: dlErr } = failedAt && Date.now() - failedAt.at < 3600_000 ? { data: null, error: null } : await admin.storage.from("company-docs").download(d.storage_path);
        if (dlErr) errs.push(`${d.title}: download ${dlErr.message}`);
        if (failedAt && !f && !dlErr) errs.push(`${d.title}: ${failedAt.error}`);
        else if (f) {
          const r = await pdfText(Buffer.from(await f.arrayBuffer())); text = r.text;
          if (r.error) errs.push(`${d.title}: ${r.error}`);
          if (!r.text) { PDF_FAILED.set(d.id, { at: Date.now(), error: r.error ?? "PDFから文字を取り出せませんでした" }); if (PDF_FAILED.size > 500) PDF_FAILED.delete(PDF_FAILED.keys().next().value!); }
        }
      } else if (d.storage_path && d.mime_type === "text/plain") {
        const { data: f } = await admin.storage.from("company-docs").download(d.storage_path);
        if (f) {
          text = decodeText(Buffer.from(await f.arrayBuffer()));
        }
      }
      text = storable(text).trim();
      if (text) {
        // 保存できないと、下書きには使えても、画面に「AIは文字を読み取れませんでした」と出て、STEP 1 以降のAIにも渡らない
        const { error: saveErr } = await admin.from("company_documents").update({ text_content: q(text, 200_000) }).eq("id", d.id);
        if (saveErr) console.error("extract.save", saveErr.code);
      }
    }
    return { d, text, errs, foreign: false };
  });
  for (const r of results) {
    errors.push(...r.errs);
    if (r.text && !r.foreign) out.push({ title: r.d.title, kind: r.d.kind, text: q(r.text, MAX_PER_DOC), cut: r.text.length > MAX_PER_DOC });
    else skipped.push(r.d.title);
  }
  return { docs: out, skipped, errors };
}

/** 文字の取り出しを試したのに、文字が入らなかった資料の記録（会社ごと。STEP 0 の一覧の「AIは文字を読み取れませんでした」に使う） */
const UNREAD_EVENT = "docs.text.error"; // 「.error」で終わる名前は、毎朝の「7日操作なし」の判定で操作に数えない

async function noteUnread(companyId: string, ids: string[]): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("company_documents").select("id").eq("company_id", companyId).in("id", ids).is("text_content", null);
  if (error) { console.error("extract.unread", error.code); return; }
  if (!data?.length) return;
  const { error: insErr } = await admin.from("activity_log").insert({ company_id: companyId, user_id: null, event: UNREAD_EVENT, payload: { ids: data.map((d) => d.id) } });
  if (insErr) console.error("extract.unread", insErr.code);
}

/** STEP 1 以降でAIに頼んだときに、文字を読み取れなかった資料の id（あとで読めた資料も残りうるので、いま文字が無いことは使う側で確かめる） */
export async function loadUnreadDocIds(companyId: string): Promise<Set<string>> {
  const { data, error } = await createAdminClient().from("activity_log").select("payload").eq("company_id", companyId).eq("event", UNREAD_EVENT).order("created_at", { ascending: false }).limit(50);
  if (error) console.error("extract.unread", error.code);
  return new Set((data ?? []).flatMap((r) => ((r.payload as { ids?: string[] } | null)?.ids ?? [])));
}

/** 文字の取り出しを試した資料（読めない資料やURLを、AIに頼むたびに開き直さない。同じサーバ内で30分） */
const TRIED = new Map<string, number>();

/**
 * 登録してから一度も文字を取り出していない資料・URLがあれば、取り出しておく。
 * 取り出しは STEP 0 の「下書きを作る」でしか動かないため、資料を登録しただけで STEP 1 へ進んだ会社や、下書きのあとに足した資料では、
 * 本文がAIに渡らず、どの会社でも言える下書きになる。
 * 戻り値 false = 資料の一覧を読めなかった・取り出しそのものに失敗した
 */
export async function ensureDocTexts(companyId: string): Promise<boolean> {
  const { data, error } = await createAdminClient().from("company_documents").select("id, url, mime_type").eq("company_id", companyId).is("text_content", null);
  if (error) { console.error("extract.ensure", error.code); return false; }
  const todo = (data ?? []).filter((d) => (d.url || d.mime_type === "application/pdf" || d.mime_type === "text/plain") && Date.now() - (TRIED.get(d.id) ?? 0) > 30 * 60_000);
  if (!todo.length) return true;
  if (TRIED.size > 500) TRIED.clear();
  // 読めなかった資料は、これまでどおり材料に入らないだけ（ほかの資料でAIに頼む）。取り出しそのものができなかったときは、本文の無いまま進めない。
  // 時間がかかりすぎるときは、取り出せた分で進む（AIの時間を残す。残りも読め次第保存されるので、次に頼むときに使われる）
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    extractCompanyDocs(companyId, todo.map((d) => d.id)).then(() => "all" as const, (e) => { console.error("extract.ensure", e instanceof Error ? e.message : String(e)); return "failed" as const; }),
    new Promise<"late">((r) => { timer = setTimeout(() => r("late"), 90_000); }),
  ]);
  clearTimeout(timer);
  if (done === "failed") return false;
  // 途中で切り上げたときは、まだ開いていない資料もあるので「試した」にしない
  if (done === "all") {
    for (const d of todo) TRIED.set(d.id, Date.now());
    await noteUnread(companyId, todo.map((d) => d.id));
  }
  return true;
}
