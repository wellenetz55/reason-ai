/**
 * 入力された文字を、登録してよいWebのURLに直す。だめなら null。
 * 「なし」「未定」のような言葉や、末尾の句読点、メール・FTPなどは受け付けない。
 * URLを2つ続けて貼ったとき・後ろに説明を書いたときも受け付けない（「登録しました」と出るのに、どこにも無いページになり、AIが読めないため）。
 * 1行の欄に2行を貼ると改行が消えるので、2つのURLがすき間なくつながった形も見る。「?」「#」より後ろは、別のURLや空白が入ることがあるので、字か空白のすぐ後ろに続くURLだけを見る（「?u=https://…」は通す）。
 */
export function normalizeWebUrl(input: string): string | null {
  if (input.length > 4000) return null; // 保存できる長さを超えたものは調べない（末尾の句読点を探す処理が、長い文では何十秒もかかるため）
  let u = input.trim().replace(/[、。，．）」』,]+$/u, "");
  if (!u) return null;
  const head = u.split(/[?#]/, 1)[0];
  if (/\s/.test(head)) return null;
  if (/^.+https?:\/\//i.test(head) && !/^(https?:\/\/)?web\.archive\.org\//i.test(head)) return null; // 保存版のページ（web.archive.org）のURLは、中に元のURLが入る
  if (/[A-Za-z0-9_\s-]https?:\/\//i.test(u.slice(head.length))) return null;
  // 「…co.jp会社案内」：「/」の無いURLのすぐ後ろに説明が続くと、ホスト名の終わりに日本語が混ざる（「日本語.jp」「例.みんな」は混ざらない）
  const end = head.replace(/^https?:\/\//i, "").split(/[/:]/, 1)[0].split(".").pop() ?? "";
  if (/[A-Za-z0-9]/.test(end) && /[^\x00-\x7f]/.test(end)) return null;
  if (!/^https?:\/\//i.test(u)) {
    // スキームが無いときは、ホスト名らしい形（例：example.co.jp/path）だけ https:// を付ける
    if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#]|$)/.test(u)) return null;
    u = "https://" + u;
  }
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol) || x.username || x.password || !x.hostname.includes(".")) return null;
    return x.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}
