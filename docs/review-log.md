# 冬季休暇の点検ログ（2026-12-29 〜 2027-01-04）

1時間ごとの無人点検の引き継ぎ。新しい回が上。

## 平松さんに確認が必要なこと（毎回更新）

1. **`npm run lint` が、点検を始める前（v1.439）から14件のエラーで通りません。** 中身は「画面を描く途中で `Date.now()` を呼んでいる」「effect の中で setState している」という書き方への指摘で、`(app)/layout.tsx`・`(admin)/layout.tsx`・`admin/page.tsx`・`login/page.tsx`・`closed/page.tsx`・`RowList.tsx`・`PendingBar.tsx`・`ClientEnv.tsx`・`SealRetryNotice.tsx`・`SideNav.tsx` にあります。動作の不具合ではなく、直すと関係ない書き換えが広がるため触っていません。点検では「**変更の前後で lint のエラーが増えていないこと**＋ build が通ること」を条件に push しています。この扱いでよいか、または lint の14件を直してよいか、ご判断ください。
2. **Next.js 16.4.2 に既知の脆弱性の案内が出ています**（build 時に「known security vulnerability」と表示）。`npm audit` は 6件（high 3・moderate 3：next、zod、exceljs が使う uuid / unzipper など）。exceljs の修正は破壊的な入れ替え（1.7.0 へ戻す）になるため未対応。next の更新はパッチ版で済む可能性がありますが、どの版が必要か未確認のため上げていません。次回以降に、同じ 16.4 系のパッチで直るかを調べます。
3. このタスクの手順には STEP 1「ブレーキをはずす」・STEP 2「体験価値をみがく」とありますが、アプリの名前は STEP 1「提供価値・体験価値を出す」・STEP 2「まとめて絞る」です。アプリの STEP 1・2 を「最初の体験」として点検しています。
4. 手順にある `add_repo` の道具はこの実行環境に無く、リポジトリは最初から用意されていました（支障なし）。Supabase は今回読んでいません。
5. **タグ（v1.440・v1.441）は GitHub に送れませんでした。** この実行環境からのタグの送信は拒まれます（GitHub 側にはこれまでのタグもありません）。main への push は届いており、バージョンは package.json とコミットで追えます。以後もタグは手元で付けるだけになります。

## 次に見る場所

- A：STEP 0「会社を知る」（資料・URLの登録、AIの下書き、直す／承認／保留、空の状態、エラーの出方）。次の回は STEP 2「まとめて絞る」（偏り診断・ふわっと診断）。診断結果の画面（`DiagnosisView`・`ProgramStart`・`KickoffPicker`）は今回途中までなので、その続きも。
- B の続き：RLS（`supabase/migrations/` を読むだけ）と、STEP 0 のファイル受け取り（`step0/actions.ts`・`src/server/extract.ts`・`pdfWorker.ts`）。next のパッチ版の確認。
- そのあと C（二重送信・改行・封・20組の数え方・Cron）→ D。

---

## 2026-12-29 21時の回（1回目）

**見た場所**
- A：サインイン（`login/`・`auth/callback`・`signinThrottle`）→ ホーム（`(app)/page.tsx`）→ 診断結果の入口（`diagnosis/page.tsx`・`actions.ts`）→ STEP 1（`sheet/diverge/page.tsx`・`actions.ts`・`RowList`・`server/sheet.ts`・`ai/client.ts`・`aiGuard.ts`・`outputFilter.ts`）
- B：`lib/session.ts`（閲覧モードの書き込み止め）、`proxy.ts`、`stageGuard.ts`、`api/documents/[id]`、`ask`・`report`・`homework` のサーバ処理、`npm audit`

**確認できた不具合と直した内容**
- **v1.440**　STEP 1 で「この面でAIに下書きを出させる」「体験価値が空の行に、AIの下書きを付ける」を押し、AIが使える下書きを1つも返さなかった（空の配列、空の文だけ、対象外の行だけ）とき、成功として記録されて画面に何も出なかった（押したのに何も起きない）。0件のときは「AIに頼みましたが、新しい案が出ませんでした。別の面を選んで…」と出す（STEP 3 以降と同じやり方。お知らせは30分で消える）。空白だけの提供価値を行として足すこともなくなる。
- **v1.441**（文言）　STEP 1 の「面を選ぶ」「いちばん薄い面」を、「面（問いの角度）を選ぶ」「まだ組が少ない面」に言い直した。
- Fable のレビュー：直す前の指摘は「起きる」と確認。差分は2往復（面を切り替えても「この面では」と出る・お知らせが残り続ける、の指摘を反映。画面内の言い方のずれも直した）。build 通過。lint は上の1のとおり。

**見送ったこと（理由）**
- AIの返答が上限（下書き 1500 トークン）で途中で切れると、JSONとして読めず「下書きを作れませんでした」になり、押し直しても同じになりうる。`complete()` は切れたこと（stop_reason）を見ていない。5組で実際に上限へ届くかは確かめられていない（推測）ので直していない。
- STEP 1 の体験価値の下書きで、AIを待つ間にお客様が全行を埋めた場合も「成功」と記録される（実害なし）。
- `doReviewRow` は action の値を検査していない（画面からは決まった値しか来ない。自社の行に限られる）。
- サインイン・診断・ホーム・認可まわりでは、確認できた不具合なし。
