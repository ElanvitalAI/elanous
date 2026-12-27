// EN-SCREENS-HAVE-NO-KOREAN — a screen that was put into English stays in English. Real: the page code, the word files. Fake: none.
// The screens are listed in english-screens/<group>.txt, one page file on each line. A screen that is not listed is not looked at.
// Done-when: a listed screen has no Korean that is drawn on an English screen.
// Done-when: what a listed screen says through the word list has a Korean row, so a Korean screen does not turn English.
// Done-when: no English line is written twice in the word files.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedKorean, spokenWords } from '../../../../scripts/fixed-korean.js';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words.js';
import { renderNewsletterForSim, renderNextStepsForSim, renderRecommendationsForSim, renderSetupForSim } from '../../../../apps/pwa/src/app/setup/setup-render-sim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PWA = fileURLToPath(new URL('../../../../apps/pwa/src/', import.meta.url));
const LISTS = fileURLToPath(new URL('./english-screens/', import.meta.url));
/** The same in both languages: a name, a number, a sign. */
const SAME = /^[^a-z]*$|^(?:Elanous|Google|OpenRouter|TimelyRouter)$/u;

/** English keys of the word files: a line that starts with a quoted key. */
const keysOf = (source: string): string[] => [...source.matchAll(/^ {2}(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"):/gmu)].map((m) => m[1] ?? m[2]!);

export function wrongWords(file: string, source: string): string[] {
  return [
    ...fixedKorean(file, source).map((row) => `${row.file}:${row.line} is Korean on an English screen: ${row.text}`),
    ...spokenWords(file, source).filter((text) => !SAME.test(text) && screenWords(text, true) === text).map((text) => `${file}: no Korean row for «${text}»`),
  ];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-HAVE-NO-KOREAN',
  title: 'A screen that was put into English stays in English',
  async run(ctx) {
    const failures: string[] = [];
    const html = renderSetupForSim();
    if (!html.includes('Connect AI') || /[가-힣]/u.test(html)) failures.push('setup header English render is incorrect');
    if (screenWords('Connect AI', true) !== 'AI 연결') failures.push('setup header Korean translation is incorrect');
    const recommendations = renderRecommendationsForSim();
    if (!recommendations.includes('Checking recommended settings…') || /[가-힣]/u.test(recommendations)) failures.push('setup recommendations English render is incorrect');
    if (screenWords('Checking recommended settings…', true) !== '추천 설정 확인 중…') failures.push('setup recommendations Korean translation is incorrect');
    const steps = renderNextStepsForSim();
    if (!steps.includes('Next setup steps (optional)') || /[가-힣]/u.test(steps)) failures.push('optional setup English render is incorrect');
    if (screenWords('Next setup steps (optional)', true) !== '다음 셋업(선택)') failures.push('optional setup Korean translation is incorrect');
    const newsletter = renderNewsletterForSim();
    if (!newsletter.includes('Check newsletter preference') || /[가-힣]/u.test(newsletter)) failures.push('newsletter English render is incorrect');
    if (screenWords('No preference has been recorded.', true) !== '기록된 수신 선택이 없습니다.') failures.push('newsletter Korean translation is incorrect');
    const screens = readdirSync(LISTS).flatMap((list) => readFileSync(join(LISTS, list), 'utf8').split('\n').map((line) => line.trim()).filter(Boolean));
    for (const file of screens) failures.push(...wrongWords(file, readFileSync(join(PWA, file), 'utf8')));
    const seen = new Map<string, string>();
    for (const file of ['screen-words.ts', ...readdirSync(join(PWA, 'lib/words')).map((name) => `words/${name}`)]) {
      for (const key of keysOf(readFileSync(join(PWA, 'lib', file), 'utf8'))) {
        if (seen.has(key)) failures.push(`«${key}» is written in ${seen.get(key)} and in ${file}`);
        seen.set(key, file);
      }
    }
    // The check itself: what it is there for is caught, and a line that picks a language is not.
    const caught = [
      wrongWords('x.tsx', "const A = () => <p>터미널</p>;").length, wrongWords('x.tsx', "const A = () => <p>{t('Closed')}</p>;").length,
      wrongWords('x.tsx', "const A = () => <p>{t('Nobody wrote this row')}</p>;").length, wrongWords('x.tsx', "const A = () => <p>{korean ? '터미널' : 'Terminal'}</p>;").length,
    ].join();
    ctx.recorder.event('desktop.check', { screens: screens.length, words: seen.size, caught });
    if (caught !== '1,0,1,0') failures.push(`the check catches: got ${caught} want 1,0,1,0`);
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
