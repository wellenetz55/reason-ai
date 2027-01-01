/** 「誰向け」に入れた文に「向け」を付ける。「〇〇向け」「〇〇向け（50名以下）」「〇〇向けに」と書いてあるときは、「向け」を重ねない */
export const forWhom = (target: string): string => { const t = target.trim(); return /(向け|むけ)[にの]?\s*([（(][^（()）]*[）)])?[\s。．、]*$/.test(t) ? t : `${t}向け`; };
