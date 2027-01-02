import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/** AI呼び出しを包み、失敗を activity_log に残す（画面は落とさない）。戻り値 null = 失敗 */
/** 1社あたりのAI呼び出しの上限（直近10分・全機能合計）。連打やスクリプトで費用が膨らむのを防ぐ */
const AI_EVENTS = ["profile.draft", "row.draft", "vague_check.run", "vague_check.redraft", "because.draft", "brakes.draft", "counter.draft", "litmus.draft", "evidence.draft"];
const AI_LIMIT_10MIN = 30;

export async function aiGuard<T>(supabase: SupabaseClient, companyId: string, userId: string, event: string, fn: () => Promise<T>): Promise<T | null> {
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await supabase.from("activity_log").select("id", { count: "exact", head: true }).eq("company_id", companyId).gte("created_at", since)
    // 実際にAIへ送った回数（.start）だけを数える。成功・失敗・止めた記録は数えない（止めている間の再試行で上限が延び続けないように）
    .in("event", AI_EVENTS.map((e) => `${e}.start`));
  if ((count ?? 0) >= AI_LIMIT_10MIN) {
    await supabase.from("activity_log").insert({ company_id: companyId, user_id: userId, event: `${event}.error`, payload: { msg: "rate_limited" } });
    return null;
  }
  // 呼び出しを先に記録する（成功・失敗の記録が無い呼び出しも回数に数える）
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: userId, event: `${event}.start` });
  try {
    const out = await fn();
    // 終わった記録（成功）。始めた記録だけが残っていれば、時間切れで打ち切られたと分かる
    await supabase.from("activity_log").insert({ company_id: companyId, user_id: userId, event: `${event}.done` });
    return out;
  } catch (e) {
    const raw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    // 記録はお客様も読めるので、エラー文そのものは残さず種類だけにする（本文はサーバのログへ）
    console.error(`${event}.error`, raw.slice(0, 1000));
    const msg = /credit balance/i.test(raw) ? "credit" : /timeout|timed out|abort/i.test(raw) ? "timeout" : "error";
    await supabase.from("activity_log").insert({ company_id: companyId, user_id: userId, event: `${event}.error`, payload: { msg } });
    return null;
  }
}

/** 御社の内容を読み込めず、AIに頼まなかったことを残す（画面の知らせは lastAiError が出す。AIへは送っていないので、回数には数えない） */
export async function noteReadFailure(supabase: SupabaseClient, companyId: string, userId: string, event: string): Promise<void> {
  await supabase.from("activity_log").insert({ company_id: companyId, user_id: userId, event: `${event}.error`, payload: { msg: "read" } });
}

/** 直近のAIエラーを顧客向けの文にする */
export async function lastAiError(supabase: SupabaseClient, companyId: string, event: string, opts?: { maxAgeMin?: number }): Promise<string | null> {
  const { data } = await supabase.from("activity_log").select("event, payload, created_at").eq("company_id", companyId).in("event", [event, `${event}.error`, `${event}.start`, `${event}.done`]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const age = Date.now() - new Date(data.created_at).getTime();
  // 1日たった失敗は出さない（次にAIへ頼むまで残り続け、日を改めて開いたときに、いま失敗したように見えるため）
  if (age > 24 * 60 * 60_000) return null;
  // 始めた記録だけが残り、6分たっても結果が無い＝サーバの時間切れで打ち切られた（エラーの記録も残らない）
  if (data.event === `${event}.start`) {
    return age > 6 * 60_000 ? "時間内に下書きを作れませんでした。資料やURLを減らすか、しばらくしてからもう一度お試しください。" : null;
  }
  if (data.event !== `${event}.error`) return null;
  // 行ごとの小さな頼みごと（1組だけの言い直し案など）の失敗は、古くなったら出さない
  if (opts?.maxAgeMin && age > opts.maxAgeMin * 60_000) return null;
  const msg = String((data.payload as { msg?: string })?.msg ?? "");
  if (msg === "credit" || /credit balance/i.test(msg)) return "AIの利用枠が不足しているため、下書きを作れませんでした。ベレネッツ側で補充します。お手数ですが「ベレネッツに質問を残す」からお知らせください。";
  // 止めるのは直近10分の回数なので、10分たてば頼める。「いったん止めています」を出し続けない
  if (msg === "rate_limited" && age > 10 * 60_000) return null;
  if (msg === "rate_limited") return "短い時間にAIへの依頼が続いたため、いったん止めています。10分ほど置いてから、もう一度お試しください。";
  if (msg === "timeout" || /timeout|timed out/i.test(msg)) return "時間内に下書きを作れませんでした。資料を減らすか、しばらくしてからもう一度お試しください。";
  if (msg === "review_read") return "御社の内容を読み込めなかったため、AIのレビューを始めていません。少し待ってから、もう一度お試しください。";
  if (msg === "review_save") return "AIのレビューは終わりましたが、結果を保存できませんでした。お手数ですが、少し待ってから、もう一度お試しください。";
  // 0件だった・読み込めなかったお知らせは、30分たったら出さない（そのあと自分で書き足しても、次にAIへ頼むまで残り続けないように）
  if (msg === "read" || msg === "empty_rows" || msg === "empty" || msg === "no_text" || msg === "empty_review" || msg === "moved" || msg === "moved_pair" || msg === "moved_litmus" || msg === "gone_litmus" || msg === "gone") {
    if (age > 30 * 60_000) return null;
    if (msg === "read") return "御社の内容を読み込めなかったため、AIに頼んでいません。少し待ってから、もう一度お試しください。";
    if (msg === "moved") return "下書きを待つあいだに、提供価値の文が別の画面で直されたため、下書きは入れていません。いまの文でよければ、もう一度お試しください。";
    if (msg === "moved_pair") return "下書きを待つあいだに、頼んだ組の提供価値か体験価値の文が別の画面で直されたため、下書きは入れていません。いまの文でよければ、もう一度お試しください。";
    if (msg === "moved_litmus") return "仮判定を待つあいだに、頼んだ組の文（提供価値・体験価値・なぜなら）が別の画面で直されたため、仮判定は入れていません。いまの文でよければ、もう一度お試しください。";
    if (msg === "gone_litmus") return "仮判定を待つあいだに、頼んだ組が別の画面で保留・却下になったため、仮判定は入れていません。";
    if (msg === "gone") return "下書きを待つあいだに、頼んだ組やブレーキが別の画面で外されたため（保留・却下を含みます）、下書きは入れていません。";
    if (msg === "empty_review") return "AIに頼みましたが、レビューの結果が返りませんでした。お手数ですが、もう一度お試しください。";
    if (msg === "no_text") return "登録した資料から文字を読み取れなかったため、下書きを作れませんでした（画像だけの資料や、開けないURLは読めません）。会社案内やWebサイトの文章を「テキストを貼る」に貼るか、文字を選べるPDFを上げてから、もう一度お試しください。";
    return msg === "empty_rows" ? "AIに頼みましたが、新しい案が出ませんでした。別の面を選んでもう一度試すか、御社の言葉で1組足してください。" : "AIに頼みましたが、下書きが出ませんでした。もう一度試すか、御社の言葉で書いてください。";
  }
  return "下書きを作れませんでした。しばらくしてからもう一度お試しください。続くときは「エラーレポート」からお知らせください。";
}

/**
 * STEP 1 で、いま自分がした操作の結果を1行で返す（足した行・AIの下書きは一覧のいちばん下に入り、押したあと画面に変化が見えないため）。
 * 2分たったら出さない。addOnly: AIのエラー文が出ているときは、AIの下書きのお知らせは出さず、そのエラーより後の「1組足す」の結果だけを返す（AIに頼んで失敗したのに、前に足した行の「足しました」が並ぶのを防ぐ）。
 */
export async function lastRowNotice(supabase: SupabaseClient, companyId: string, userId: string, opts?: { addOnly?: boolean }): Promise<{ text: string; seq?: number } | null> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("event, payload").eq("company_id", companyId).eq("user_id", userId).in("event", opts?.addOnly ? ["row.draft.error", "row.add"] : ["row.draft", "row.add"]).gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const p = (data.payload ?? {}) as { n?: unknown; kind?: unknown; first?: unknown; seq?: unknown; half?: unknown; moved?: unknown };
  if (data.event === "row.draft.error") return null;
  if (data.event === "row.add") {
    const seq = Number(p.seq) || 0;
    if (!seq) return null; // 足せなかったときの理由は、入力欄の下に出している（addRow・KeepForm）
    return { text: `御社が書いた行を、No.${seq} として下の一覧のいちばん下に足しました。${p.half ? "体験価値が空の行は、まだ組の数に入りません。その行の「直す」から体験価値を書くと、1組になります。" : ""}`, seq };
  }
  const n = Number(p.n) || 0;
  if (n <= 0) return null;
  // 文は「足した時点」のことだけを言う（このあと承認・直すをしても食い違わないように）
  const rule = "AIの下書きは、承認・確定するまで組の数には入りません。";
  if (p.kind === "experience") return { text: `AIが${n}行に体験価値の下書きを付けました。下の一覧で確かめてください。${rule}${Number(p.moved) ? `待つあいだに提供価値の文が別の画面で直された${Number(p.moved)}行には、入れていません。` : ""}` };
  const first = Number(p.first) || undefined;
  return { text: `AIが下書きを${n}行足しました。下の一覧のいちばん下${first ? `（No.${first}から）` : ""}に入れてあります。${rule}`, seq: first };
}

/**
 * STEP 7 で、いま自分が頼んだ「AIに探してもらう」の結果を1行で返す（候補は下の組ごとの一覧に入るだけで、
 * 1件も見つからなかったときはボタンの数字が減るだけになり、待ったあと何が起きたか分からないため）。2分たったら出さない。
 * 探した組の数は、実際に探した印（tried）の数で言う（待つ間に別の画面で候補が入った組は数えない）。
 */
export async function lastEvidenceNotice(supabase: SupabaseClient, companyId: string, userId: string, /** いまAIが探せる組の数（0ならボタンが無いので「もう一度押すと」と言わない） */ searchable: number): Promise<string | null> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("payload").eq("company_id", companyId).eq("user_id", userId).eq("event", "evidence.draft").gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const p = (data.payload ?? {}) as { n?: unknown; tried?: unknown; unread?: unknown; moved?: unknown; gone?: unknown };
  const searched = Array.isArray(p.tried) ? p.tried.length : 0;
  const moved = Number(p.moved) || 0, gone = Number(p.gone) || 0;
  const movedNote = [
    moved > 0 ? `待つあいだに「なぜなら」やブレーキへの答えが別の画面で変わった${moved}組には、候補を入れていません。${searchable > 0 ? "もう一度ボタンを押すと、いまの文で探せます。" : ""}` : "",
    gone > 0 ? `待つあいだに保留・却下になった${gone}組には、候補を入れていません。` : "",
  ].join("");
  if (searched <= 0) return movedNote || null;
  const n = Number(p.n) || 0;
  const unread = Array.isArray(p.unread) ? p.unread.map((t) => String(t).replace(/\s+/g, " ")) : [];
  const unreadNote = unread.length ? `\n次の資料は文字を読み取れなかったため、探していません：${unread.slice(0, 3).map((t) => `「${t}」`).join("")}${unread.length > 3 ? ` ほか${unread.length - 3}件` : ""}。この中に裏づけがあるときは、下の組ごとの「証拠を足す」から入れてください。` : "";
  if (n > 0) return `今回、AIが${searched}組を探し、証拠の候補を${n}件見つけました。下の組ごとの一覧に「候補」として入れました。候補は、担当者が採用するまで証拠になりません。${movedNote}${unreadNote}`;
  return `今回、AIが${searched}組を探しましたが、会社の資料・面談の記録・適合診断の中に、裏づけになる箇所は見つかりませんでした（長い資料・記録は、一部だけを読んでいます）。この${searched}組は、「なぜなら」を書き直すまで、AIがもう一度探すことはありません。お客様の声や数字を集めて、下の組ごとの「証拠を足す」から入れてください。${movedNote}${unreadNote}`;
}

/**
 * STEP 0 で、いま自分が頼んだ「御社の説明」の下書き作りの結果を1行で返す（作り直しでは、承認済みなどの項目は変わらず、
 * 待ったあと画面に変化が見えないことがあるため）。2分たったら出さない。
 */
export async function lastProfileNotice(supabase: SupabaseClient, companyId: string, userId: string): Promise<string | null> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("payload").eq("company_id", companyId).eq("user_id", userId).eq("event", "profile.draft").gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const p = (data.payload ?? {}) as { n?: unknown; filled?: unknown; partial?: unknown };
  const n = Number(p.n) || 0;
  const filled = Number(p.filled ?? p.n) || 0;
  const kept = "承認済み・直した・保留の項目と、「戻す」で直し中の御社の文は変えていません。";
  // 長さの上限で途中までしか読ませていない資料があれば知らせる（登録した文がすべて使われたと思われないように）
  const partial = Array.isArray(p.partial) ? p.partial.map((t) => String(t).replace(/\s+/g, " ")) : [];
  const cutNote = partial.length ? `\n資料が長いため、次の資料は前のほうだけを読みました：${partial.slice(0, 3).map((t) => `「${t.length > 40 ? `${t.slice(0, 40)}…` : t}」`).join("")}${partial.length > 3 ? ` ほか${partial.length - 3}件` : ""}。読ませたい所が後ろのほうにあるときは、その部分だけを「テキストを貼る」で登録してから、作り直してください。` : "";
  if (filled > 0) return `AIが${filled}項目に下書きを入れました。下で1項目ずつ確かめてください（承認済み・直した・保留の項目は変えていません）。${cutNote}`;
  if (n > 0) return `下書きを作りましたが、新しく下書きが入った項目はありません（資料に見つかりませんでした）。${kept}${cutNote}`;
  return `下書きを作りましたが、書き換える項目がありませんでした。${kept}項目を変えたいときは、その項目の「直す」から書けます。${cutNote}`;
}

/**
 * STEP 3・4・5 の「まとめてAIの下書きを付ける」の結果を1行で返す（頼んだうちの一部にしか入らなかったとき、ボタンの数字が少し減るだけで、
 * 残りがどうなったか分からないため）。2分たったら出さない。left：返らなかった・保存できなかった数（待つ間に御社が書いた分は入れない）。
 * empty：いま空のままの数（0なら、そのあと埋まったので、入らなかった分は言わない）。
 */
export async function lastBatchNotice(supabase: SupabaseClient, companyId: string, userId: string, event: "brakes.draft" | "counter.draft" | "because.draft", unit: "件" | "組", empty: number): Promise<string | null> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("payload").eq("company_id", companyId).eq("user_id", userId).eq("event", event).gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const p = (data?.payload ?? {}) as { n?: unknown; got?: unknown; asked?: unknown; left?: unknown; redraft?: unknown };
  if (p.redraft) return null; // 1枚だけの頼み直しの結果は、その答えの所に出ている
  const n = Number(p.got ?? p.n) || 0; // STEP 3 は1組に何枚も付くので、枚数（n）ではなく組の数（got）で言う
  const left = empty > 0 ? Number(p.left) || 0 : 0;
  const text = [
    n > 0 ? `AIが${n}${unit}に下書きを付けました。下の一覧で1${unit}ずつ確かめてください。` : "",
    left > 0 ? `今回AIに頼んだ${Number(p.asked) || left}${unit}のうち${left}${unit}には、下書きが入りませんでした。もう一度ボタンを押すか、御社の言葉で書いてください。` : "",
  ].join("");
  return text || null;
}

/**
 * STEP 6 の「AIの仮判定」が、頼んだ組の一部に入らなかったことを1行で返す（全部に入ったときは、画面の「全○組に付いています」などで分かるので出さない）。2分たったら出さない。
 * empty：いま仮判定が無い組の数（0なら、そのあと付いたので出さない）
 */
export async function lastLitmusNotice(supabase: SupabaseClient, companyId: string, userId: string, empty: number): Promise<string | null> {
  if (empty === 0) return null;
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("payload").eq("company_id", companyId).eq("user_id", userId).eq("event", "litmus.draft").gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const p = (data?.payload ?? {}) as { n?: unknown; moved?: unknown; left?: unknown; gone?: unknown };
  const moved = Number(p.moved) || 0, left = Number(p.left) || 0, gone = Number(p.gone) || 0;
  if (moved + left <= 0) return null;
  return [
    `AIが${Number(p.n) || 0}組に仮判定を付けました。`,
    moved > 0 ? `待つあいだに文が別の画面で直された${moved}組には、入れていません。` : "",
    gone > 0 ? `保留・却下になった${gone}組には、入れていません。` : "",
    left > 0 ? `${left}組は、仮判定が付きませんでした。` : "",
    "もう一度ボタンを押すと、残りの組をAIに頼めます。",
  ].join("");
}

/**
 * STEP 2 で、いま自分が頼んだ「AIにレビューしてもらう」の結果を1行で返す（ボタンの近くは「最終レビュー」の時刻が変わるだけで、
 * 問題なしとされた組は一覧のずっと下に出るため、待ったあと何が起きたか分からない。一部の組の結果が返らなかったことも分からない）。2分たったら出さない。
 */
export async function lastReviewNotice(supabase: SupabaseClient, companyId: string, userId: string): Promise<string | null> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase.from("activity_log").select("payload").eq("company_id", companyId).eq("user_id", userId).eq("event", "vague_check.run").gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const p = (data?.payload ?? {}) as { n?: unknown; clear?: unknown; asked?: unknown; left?: unknown };
  if (p.clear === undefined) return null; // この形で残す前の記録
  const n = Number(p.n) || 0, clear = Number(p.clear) || 0, left = Number(p.left) || 0;
  if (n === 0 && left === 0) return "AIのレビューは終わりましたが、待つ間に、頼んだ組が別の画面で決められたか、文が直されたため、結果は入れていません。";
  return [
    n > 0 ? `AIが${n}組をレビューしました。` : "",
    n - clear > 0 ? `ふわっとした所があるとされたのは${n - clear}組です。下の一覧で、1組ずつ確かめてください。` : "",
    clear > 0 ? `${n - clear > 0 ? "ほかの" : ""}${clear}組は、AIが「このままで通用する」と判断しました（何もしなくて構いません）。` : "",
    left > 0 ? `今回AIに頼んだ${Number(p.asked) || left}組のうち${left}組は、結果が返りませんでした。もう一度ボタンを押すと、AIに頼み直せます。` : "",
  ].join("") || null;
}
