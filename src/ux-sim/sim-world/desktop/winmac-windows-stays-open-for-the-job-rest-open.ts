// Partial evidence: recovery must not claim a foreign lock was released.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releasePrlVmLock, type CarrierSh } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-WINDOWS-STAYS-OPEN-FOR-THE-JOB-REST-OPEN',
  title: 'Do not claim a foreign Windows lock was released',
  async run(ctx) {
    const screen = createScreenEntryService({ stateRoot: () => ctx.universeRoot, platform: () => 'darwin' });
    const call = { sessionId: 'three-steps', isLocalDesktop: true, isOperator: true };
    const say = 'Windows make a table, Mac check it, Windows update it';
    const plan = await screen.prepare(call, { app: 'Excel', say });
    const expected = [
      { computer: 'windows', words: 'Windows make a table,', usesResultOf: null },
      { computer: 'mac', words: 'Mac check it,', usesResultOf: 0 },
      { computer: 'windows', words: 'Windows update it', usesResultOf: 1 },
    ];
    if (!plan.ok || JSON.stringify(plan.parts) !== JSON.stringify(expected)) return simWorldFailure('three-step plan not preserved', 'the start card must name all three steps');
    const result = await screen.run(call, { app: 'Excel', say, approvalId: plan.approvalId, planHash: plan.planHash });
    if (result.ok || result.reason !== 'handoff_unavailable') return simWorldFailure('unsupported handoff was not refused', 'unimplemented handoff must not run');
    const home = join(ctx.universeRoot, 'lock-home');
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const token = '11111111-1111-4111-8111-111111111111';
    const dir = join(home, 'locks', id);
    mkdirSync(dir, { recursive: true });
    const sh: CarrierSh = command => {
      const r = spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: home } });
      return { status: r.status, stdout: r.stdout };
    };
    try {
      writeFileSync(join(dir, 'owner'), '22222222-2222-4222-8222-222222222222');
      const foreign = releasePrlVmLock(sh, { id, token, dir: 'locks' });
      if (foreign || !existsSync(dir)) return simWorldFailure('foreign lock reported released', 'foreign lock must remain and be reported unreleased');
      writeFileSync(join(dir, 'owner'), token);
      if (!releasePrlVmLock(sh, { id, token, dir: 'locks' }) || existsSync(dir)) return simWorldFailure('owned lock not released', 'owned lock must be released');
      if (!releasePrlVmLock(sh, { id, token, dir: 'locks' })) return simWorldFailure('repeat release failed', 'absent lock release must be idempotent');
      ctx.recorder.event('windows.lock.release', { foreign: false, owned: true, repeated: true });
      return { ok: true as const };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
