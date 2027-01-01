import { NextResponse } from "next/server";
import { requireCustomer } from "@/lib/session";
import { STAGES, isStageOpen } from "@/lib/stages";
import { buildExport } from "@/server/export";

/** Excelを作れなかったときの画面。key・href は STAGES の決まった値だけ（URLの文字は入れない） */
const failedPage = (key: string, href: string) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Excelを作れませんでした</title>
<style>:root{color-scheme:light dark}body{font-family:"Noto Sans JP","Hiragino Sans",Meiryo,sans-serif;line-height:1.8;max-width:36em;margin:0 auto;padding:56px 24px}h1{font-size:22px}p{font-size:14px}a{color:inherit;margin-right:20px}</style></head>
<body><h1>Excelを作れませんでした</h1><p>処理が途中で止まったため、Excelを作れませんでした。保存した内容が消えたわけではありません。少し待って、もう一度お試しください。続くときは「エラーレポート」からお知らせください。</p>
<p><a href="/api/export?step=${key}">もう一度ダウンロードする</a><a href="${href}">元の画面に戻る</a></p></body></html>`;

/** GET /api/export?step=brakes → そのステップまでのデータをExcelで返す */
export async function GET(req: Request) {
  const { supabase, company } = await requireCustomer();
  const url = new URL(req.url);
  const step = url.searchParams.get("step") ?? "step0";
  const stage = STAGES.find((s) => s.key === step);
  if (!stage || !(isStageOpen(stage, company.status) || company.status === "locked")) return NextResponse.json({ error: "not available" }, { status: 403 });
  const buf = await buildExport(supabase, company.id, company.name, company.status, step).catch((e) => { console.error("export", e); return null; });
  // 作れなかったときは、中身の抜けたExcelを渡さず、そのことを画面で知らせる（ボタンはふつうのリンクなので、ここで画面を返す）
  if (!buf) return new NextResponse(failedPage(stage.key, company.status === "locked" ? "/" : stage.href), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date()).replace(/-/g, "");
  const filename = encodeURIComponent(`提供価値シート_${company.name}_${stage.step.replace(" ", "")}_${date}.xlsx`);
  return new NextResponse(buf as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
      "Cache-Control": "no-store",
    },
  });
}
