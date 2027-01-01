import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const cardTest = 'apps/pwa/src/components/chat/blocks/MyAppChatCard.test.tsx';
const cases = [
  '^MyAppChatCard renders AI uses when instantAiUsage has calls and renders unreadable line without count when unreadable$',
  '^a card that was used says so in one plain line and keeps the page$',
  '^a card with no recorded use shows no usage line and the page still opens$',
  '^an unreadable usage ledger says so and the page still opens$',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66309-PROOF',
  title: 'The app card retains both English and Korean usage behaviour',
  async run(ctx) {
    for (const name of cases) {
      const result = spawnSync(process.execPath, ['test', cardTest, `--test-name-pattern=${name}`], { cwd: root, encoding: 'utf8' });
      if (result.status !== 0 || !/^\s*1 pass\s*$/m.test(result.stderr)) {
        return simWorldFailure('app card regression test failed or did not run', `${name}: ${result.stderr || result.stdout || result.error?.message || `exit ${result.status}`}`);
      }
    }
    ctx.recorder.event('app-card-both-locales', { english: 'pass', korean: 'pass' });
    return { ok: true };
  },
}];
