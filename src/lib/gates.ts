import { STAGES, NOT_READY } from "@/lib/stages";

export type GateCtx = {
  status: string;
  rows: number;          // 対になっている組数（提供価値＋体験価値が両方ある行）
  rowsAll: number;       // 行数（体験価値が空の行も含む）
  mergeStarted?: boolean; // 1〜2週目で20組を割っているが、STEP 2 を始めているので開いたまま（却下で減ったとき）
  brakeKinds: number;    // 書き出したブレーキの種類数（最大4）
  brakesOpen: number;    // 先回りの答えがまだないブレーキ数
  brakesTotal?: number;  // 使っている組のブレーキの総数
  evidences: number;     // 集めた証拠の数
  step0Ready: boolean;   // STEP 0 に資料・URL・会社の説明のどれかが入っているか（空のまま先へ進めない）
  failed?: { rows: boolean; brakes: boolean; evidences: boolean }; // 読み込めなかったもの（0件とは分ける）
};

export type Gate = {
  next?: { key: string; step: string; label: string; href: string };
  ready: boolean;
  note: string;          // 進める条件、または進めない理由を一文で
  memberNote?: string;   // 担当者にしかできない操作を note で案内しているとき、メンバーに出す文（無ければ note を出す）
  byOperator?: boolean;  // ベレネッツ側の操作（面談）で開くステップか
  laterNotReady?: boolean; // 後の段階はあるが、画面がすべて準備中
};

const order = ["onboarding", "week1_2", "week3_5", "week6_8", "extended", "grace", "advisor"];
const atLeast = (status: string, s: string) => order.indexOf(status) >= order.indexOf(s);

/**
 * 各ステップから次へ進める条件。
 * 自分で満たせる条件（行数など）と、ベレネッツとの面談で開く条件（status）を分けて文で返す。
 */
export function stepGate(key: string, c: GateCtx, /** STEP 2 の出口の面談（確認セッション①）の日程についての一文。渡さなければ「ベレネッツからご連絡します」 */ meetingNote = "日程はベレネッツからご連絡します。"): Gate {
  const i = STAGES.findIndex((s) => s.key === key);
  // 次は常に「順番どおりの次の段階」。画面が準備中でも飛ばさない（NextStepBar が「準備中」と出す）
  const n = STAGES[i + 1];
  const next = n ? { key: n.key, step: n.step, label: n.label, href: n.href } : undefined;
  // 数を読み込めなかっただけのときに「あと20組」「いま0種類」などと言い切らない
  const unread = key === "diverge" ? c.failed?.rows : key === "brakes" || key === "counter" ? c.failed?.brakes : key === "evidence" ? c.failed?.evidences : false;
  // ベレネッツがすでに次の段階を開いている会社の STEP 1 は、組の数によらず進めるので閉じない
  if (unread) return { next, ready: key === "diverge" && atLeast(c.status, "week3_5"), note: "進み具合を読み込めませんでした（保存した内容は消えていません）。少し待って、画面を読み込み直してください。" };
  switch (key) {
    case "step0":
      if (!c.step0Ready) return { next, ready: false, note: "会社案内やWebサイトを1つ以上登録するか、御社の説明を1項目以上「承認」するか書き入れると、提供価値の書き出しに進めます（承認待ちの下書きや、メンバーの方の修正案・回答は、担当者が承認するまで数えません）。次の段階のAIの下書きは、ここが土台になります。" };
      return atLeast(c.status, "week1_2")
        ? { next, ready: true, note: "会社の説明を直し終えたら、提供価値の書き出しに進めます。" }
        : { next, ready: false, byOperator: true, note: "キックオフ面談のあと、ベレネッツが次のステップを開きます。" };
    case "diverge":
      if (c.rows < 20 && atLeast(c.status, "week3_5")) {
        // ベレネッツがすでに次の段階を開いている（面談で先へ進めた）なら、20組に届かなくても進める
        return { next, ready: true, note: `いま${c.rows}組。ベレネッツが次の段階を開いています。組を足しながら進めて構いません（目標30組）。` };
      }
      // STEP 2 を始めたあとに却下で20組を割ったとき：STEP 2 は開いたままなので、「あと○組で進めます」と閉じない
      if (c.rows < 20 && c.mergeStarted) return { next, ready: true, note: `いま${c.rows}組。「まとめて絞る」は、始めたあとなので開いたままです。組を足しながら進めて構いません（目標30組）。` };
      return c.rows >= 20
        ? { next, ready: true, note: c.rows >= 30 ? `${c.rows}組。出し切りました。` : `${c.rows}組。目標の30組まで出すと、絞ったあとに残る言葉が強くなります。進んでから戻って足すこともできます。` }
        : (() => {
          const head = `あと${20 - c.rows}組で進めます（目標30組）。`;
          if (c.rowsAll <= c.rows) return { next, ready: false, note: head };
          const rest = `${head}組に数えていない行が${c.rowsAll - c.rows}行あります（体験価値が空の行と、まだ承認・確定していないAIの下書き）。`;
          return { next, ready: false, note: `${rest}体験価値を埋めるか、AIの下書きを承認・確定すると組になります。`, memberNote: `${rest}体験価値が空の行は、その行の「直す」から書くと組になります。AIの下書きは、御社の担当者（主担当）が承認・確定すると組になります。` };
        })();
    case "merge":
      return atLeast(c.status, "week3_5")
        ? { next, ready: true, note: `絞った言葉をベレネッツが確認済みです。${next?.label ?? "次の段階"}に進めます。` }
        : { next, ready: false, byOperator: true, note: `絞った言葉は、確認セッション①でベレネッツと一緒に確認します。${meetingNote}面談のあと、次のステップが開きます。` };
    case "brakes":
      return c.brakeKinds >= 4
        ? { next, ready: true, note: "4種類のブレーキがそろいました。" }
        : { next, ready: false, note: `4種類のブレーキを1つ以上ずつ書き出すと進めます（いま${c.brakeKinds}種類）。` };
    case "counter":
      if ((c.brakesTotal ?? 1) === 0) return { next, ready: false, note: "外すブレーキがまだありません。先に STEP 3 でお客様のブレーキを書き出してください。" };
      return c.brakesOpen === 0
        ? { next, ready: true, note: "すべてのブレーキに先回りの答えがつきました。" }
        : { next, ready: false, note: `答えがまだ無い、または ○ の穴が残っているブレーキが${c.brakesOpen}件あります。全部に答えがそろうと進めます。` };
    case "trust":
      return { next, ready: true, note: "三連（御社は／だから、お客様は／なぜなら）を一通り見終えたら、「選ばれる理由を見極める」に進んでください。あとから戻って磨き直せます。" };
    case "litmus":
      return atLeast(c.status, "week6_8")
        ? { next, ready: true, note: "確認セッション②を終えています。証拠集めに進めます。" }
        : { next, ready: false, byOperator: true, note: "見極めの結果を確認セッション②でベレネッツと見たあと、次のステップが開きます。" };
    case "evidence":
      return c.evidences >= 1
        ? { next, ready: true, note: `証拠が${c.evidences}件つきました。「顧客接点に展開する」に進めます。` }
        : { next, ready: false, note: "証拠を1件以上つけると、「顧客接点に展開する」に進めます。" };
    default:
      return { ready: false, note: "ここが最後のステップです。完成した言葉を、使う場面ごとに展開します。" };
  }
}
