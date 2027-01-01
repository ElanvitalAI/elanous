import { join } from 'node:path';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** This is a synthetic disk probe, not a claim about the host running SimKit. */
async function lowDisk(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const fixture = officeFixture(join(ctx.universeRoot, 'low-disk'), 'happy');
  let observations = 0;
  const deps = Object.assign(fixture.d, { diskFreePct: () => { observations++; return 0; } });
  let error = '';
  try { await runOffice('up', 'sim-carrier', 3, deps); }
  catch (e) { error = String(e); }
  const clones = fixture.calls.filter(c => c[0] === 'clone').length;
  ctx.recorder.event('office.disk.low', { observations, clones, error });
  if (observations === 0) return simWorldFailure(`synthetic disk probe was not read; ${clones} clone calls occurred`, 'disk admission was not measured');
  if (error !== 'Error: Insufficient carrier free disk space; no members can be admitted' || clones !== 0) return simWorldFailure(`expected disk refusal before cloning; observed ${clones} clone calls and ${error || 'no error'}`, 'low disk was not refused');
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REBUILD-PR-63889-PROOF', title: 'Nearly full disk refuses office clones', run: lowDisk },
  { id: 'GOAL-FU-RECOVERY-68BC83DE5012288482BB-22263-PROOF', title: 'The missing disk proof is executable and detects clone admission', run: lowDisk },
];
