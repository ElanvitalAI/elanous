import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-62797-CARD-FOLLOWUP',
  title: 'Card followup retains main behavior beside the repair',
  async run(ctx) {
    const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
    const result = spawnSync(process.execPath, ['test', 'apps/pwa/src/components/chat/ChatLayout.card-followup.test.tsx'], {
      cwd, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const combined = output.includes('(pass) restored together card remains beside a completed business card followup');
    const retained = output.includes('(pass) TUI reconnect recovers CTO seat answers and overdue notices');
    ctx.recorder.event('card-followup.focused-test', { exit: result.status, combined, retained });
    if (result.error || result.status !== 0 || !combined || !retained || !output.includes('0 fail')) {
      return simWorldFailure(`Focused test did not pass with both regressions: exit=${result.status}, combined=${combined}, retained=${retained}, error=${result.error?.message ?? 'none'}`);
    }
    return { ok: true };
  },
}];
