// Synthetic terminal events enter the same live rail door used by self-update.
import { join } from 'node:path';
import { liveRailDoor } from '../../../kit/stage-ledger/rail-live.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-UPDATE-TERMINAL-ANY-NAME',
  title: 'A terminal update accepts Korean and spaced account names',
  async run(ctx) {
    const wrong: string[] = [];
    for (const [index, user, tty, expectedActor, expectedStarted] of [
      [0, '홍길동', true, 'human:terminal', true],
      [1, 'John Smith', true, 'human:terminal', true],
      [2, '3d-room', true, 'human:3d-room', true],
      [3, '홍길동', false, 'NO-ACTOR', false],
    ] as const) {
      const stateRoot = join(ctx.universeRoot, `terminal-${index}`);
      let started = 0;
      const result = await liveRailDoor({ kind: 'self-update', door: 'self-update' }, async () => {
        started++;
        return { value: 'started', rc: 0 };
      }, { stateRoot, host: 'windows-test', env: {}, terminal: { tty, user }, incident: () => {} });
      const rows = readRailRows(stateRoot);
      const request = rows.find(row => row.phase === 'request');
      ctx.recorder.event('terminal-update', { user, tty, refused: result.refused, started, actor: request?.actor ?? null });
      if (result.refused !== !expectedStarted || started !== (expectedStarted ? 1 : 0)) wrong.push(`${user} tty=${tty}: unexpected door result`);
      if (request?.actor !== expectedActor) wrong.push(`${user} tty=${tty}: actor ${request?.actor ?? 'missing'} != ${expectedActor}`);
      if (!expectedStarted && request?.outcome !== 'refused') wrong.push('non-terminal request was not recorded as refused');
    }
    return wrong.length ? simWorldFailure(wrong.join('\u2028')) : { ok: true };
  },
}];
