/** 「誰向け」に入れた文に「向け」を付ける。「〇〇向け」と書いてあるときは、「向け」を重ねない */
export const forWhom = (target: string): string => { const t = target.trim(); return /(向け|むけ)$/.test(t) ? t : `${t}向け`; };
