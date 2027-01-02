import { NextResponse } from "next/server";
import { requireOperator } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";

/** 開けなかったときの画面（新しいタブで開くので、ここで日本語の案内を返す）。文は固定で、URLの文字は入れない */
const page = (title: string, body: string, status: number) => new NextResponse(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font-family:"Noto Sans JP","Hiragino Sans",Meiryo,sans-serif;line-height:1.8;max-width:36em;margin:0 auto;padding:56px 24px}h1{font-size:22px}p{font-size:14px}</style></head>
<body><h1>${title}</h1><p>${body}</p></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

/** operator 専用: バケット内ファイルを署名URLで開く */
export async function GET(req: Request) {
  await requireOperator();
  const path = new URL(req.url).searchParams.get("path") ?? "";
  if (!path || path.includes("..")) return page("ファイルの場所が正しくありません", "このタブを閉じて、元の画面のリンクからもう一度開いてください。", 400);
  const { data, error } = await createAdminClient().storage.from("company-docs").createSignedUrl(path, 300);
  if (!data?.signedUrl) {
    console.error("admin.file", error?.message);
    return page("ファイルを開けませんでした", "先に削除されたか、いま読み込めない状態です。このタブを閉じて、元の画面を読み込み直し、もう一度開いてください。", 404);
  }
  return NextResponse.redirect(data.signedUrl);
}
