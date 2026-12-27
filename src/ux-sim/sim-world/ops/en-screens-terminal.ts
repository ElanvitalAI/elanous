// EN-SCREENS-TERMINAL — the terminal word path keeps an English device English and pins its Korean counterpart.
// Real path: the production screenWords() lookup and terminal word file. Fake boundary: device language is supplied as a literal.
import { strict as assert } from 'node:assert';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words.js';
import { TERMINAL_KO } from '../../../../apps/pwa/src/lib/words/terminal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SHELL_NOTICE = 'A new shell started. What the old one showed is above it.';
const KOREAN_NOTICE = '새 셸이 시작됐습니다. 앞 셸의 글은 그 위에 남아 있습니다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-TERMINAL',
  title: 'Terminal screen stays English on an English device',
  async run(ctx) {
    // Independent literal checks: English must not be translated, while the same production key
    // must remain Korean on a Korean device. Neither expected value is read from the product map.
    const english = screenWords(SHELL_NOTICE, false);
    const korean = screenWords(SHELL_NOTICE, true);
    const expectedEnglish = SHELL_NOTICE;
    const expectedKorean = KOREAN_NOTICE;
    ctx.recorder.event('terminal.language', { english, korean, hasTerminalRow: Object.hasOwn(TERMINAL_KO, SHELL_NOTICE) });
    try {
      assert.equal(english, expectedEnglish);
      assert.equal(korean, expectedKorean);
      assert.equal(TERMINAL_KO[SHELL_NOTICE], expectedKorean);
      assert.doesNotMatch(english, /[가-힣]/u);
      assert.match(korean, /[가-힣]/u);
    } catch (error) {
      return simWorldFailure(`terminal language check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  },
}];
