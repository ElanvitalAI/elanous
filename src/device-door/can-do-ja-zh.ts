// Fixed, local words: no translation service is consulted in front of a guest.
export const JA_ZH = {
  ja: { names: ['短い文章', '絵', '芳名帳'], thanks: 'お祝いありがとうございます。', bye: 'お越しいただきありがとうございます。', notYet: 'それはまだできません。', can: 'ならすぐにできます。', join: '、' },
  zh: { names: ['短文', '画', '留言簿'], thanks: '谢谢您的祝贺。', bye: '谢谢您的光临。', notYet: '这件事暂时还做不到。', can: '现在就可以做。', join: '、' },
} as const;
export const KIND_JA_ZH = /^[\s\p{P}\p{S}]*(?:(?:恭喜|おめでとうございます|おめでとう)[\s\p{P}\p{S}]*)+$/u;
export const BYE_JA_ZH = /^[\s\p{P}\p{S}]*(?:(?:ありがとうございます|ありがとう|さようなら|再见|謝謝|谢谢)[\s\p{P}\p{S}]*)+$/u;

/** Han belongs to Japanese when kana is present, otherwise to Chinese. Ties favor the first language encountered. */
export function language(text: string): 'ko' | 'en' | 'ja' | 'zh' {
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  const counts = { ko: 0, en: 0, ja: 0, zh: 0 }; let best: keyof typeof counts = 'en', max = 0;
  for (const ch of text) {
    const lang = /\p{Script=Hangul}/u.test(ch) ? 'ko' : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch) ? 'ja' : /\p{Script=Han}/u.test(ch) ? (kana ? 'ja' : 'zh') : /\p{Script=Latin}/u.test(ch) ? 'en' : null;
    if (lang && ++counts[lang] > max) { best = lang; max = counts[lang]; }
  }
  return best;
}
