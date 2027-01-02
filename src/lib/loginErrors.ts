/**
 * サインイン画面に出すエラーの文。URLには短い記号（?e=expired など）だけを載せ、文はここで決める。
 * URLに書いた文をそのまま出すと、正規のドメインの上で好きな文（偽の案内）を見せられてしまうため。
 */
export const LOGIN_ERRORS = {
  expired: "このリンクは使えません。すでに一度使ったリンクか、有効期限（5分）が過ぎています。メールを受け取った端末とは別のブラウザで開いた場合も無効になります。もう一度メールアドレスを入力してください。",
  noemail: "メールアドレスを入力してください",
  busy: "ただいま混み合っています。1分ほど待ってから、もう一度お試しください。",
  noprofile: "アカウント設定が完了していません。ベレネッツにお問い合わせください。",
  disabled: "このアカウントは、いまは使えなくなっています。引き続きお使いになるときや、お心当たりがないときは、ベレネッツにお問い合わせください。",
  nocompany: "サインインはできましたが、このアカウントに御社の登録が見つかりませんでした。お手数ですが、ベレネッツにお問い合わせください。",
} as const;
export type LoginErrorCode = keyof typeof LOGIN_ERRORS;
/** 「メールを送りました」の画面に、入力したアドレスを出すための cookie（打ち間違いに気づけるように）。URLには載せない */
export const SENT_TO_COOKIE = "ra_sent_to";
/** サインインの欄の位置。スマホでは案内の下にあり、付けないと、押したあとの結果（送りました・エラー）が画面の外に出て気づけない */
export const SIGNIN_HASH = "#signin";
export const loginErrorUrl = (code: LoginErrorCode) => `/login?e=${code}${SIGNIN_HASH}`;
