import { NextResponse } from "next/server";
import { requireCustomer } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { isOwnDocPath } from "@/lib/limits";

/** 開けなかったときの画面（資料は新しいタブで開くので、ここで日本語の案内を返す）。文は固定で、URLの文字は入れない */
const page = (title: string, body: string, status: number) => new NextResponse(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font-family:"Noto Sans JP","Hiragino Sans",Meiryo,sans-serif;line-height:1.8;max-width:36em;margin:0 auto;padding:56px 24px}h1{font-size:22px}p{font-size:14px}a{color:inherit}</style></head>
<body><h1>${title}</h1><p>${body}</p><p><a href="/step0#docs">登録した資料の一覧を見る</a></p></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
const notFound = () => page("この資料は見つかりませんでした", "先に別の画面で取り下げられた可能性があります。一覧でご確認ください。", 404);
const notOpened = () => page("資料を開けませんでした", "いま、この資料を読み込めませんでした。少し待って、一覧からもう一度開いてください。続くときは、登録し直すか、「エラーレポート」からお知らせください。", 503);

/** 自社の資料ファイルを開く（署名URLへリダイレクト）。他社の id では 404 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, company } = await requireCustomer();
  const { data: doc, error } = await supabase.from("company_documents").select("storage_path").eq("id", id).eq("company_id", company.id).maybeSingle();
  // 読めなかっただけのとき（22P02 は id の形が違うとき）は「見つかりません」と出さない
  if (error && error.code !== "22P02") { console.error("documents.open", error.code); return notOpened(); }
  if (!doc?.storage_path || !isOwnDocPath(company.id, doc.storage_path)) return notFound();
  const { data, error: urlErr } = await createAdminClient().storage.from("company-docs").createSignedUrl(doc.storage_path, 300);
  if (!data?.signedUrl) { console.error("documents.open", urlErr?.message); return notOpened(); }
  return NextResponse.redirect(data.signedUrl);
}
