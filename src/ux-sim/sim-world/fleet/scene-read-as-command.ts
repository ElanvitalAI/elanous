// SCENE-READ-AS-COMMAND · the shipped conductor graph over a ledger with goals that wait for a cause.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WRONGLY = 'Error: agent exited with code 1: gave up with work left: U1: On the shipped path: a listed test is not sent back — scene eln sim run fleet/OLD is missing';
const REALLY = 'Error: agent exited with code 1: gave up with work left: C1: a listed test is not sent back — scene fleet/LEFT is missing';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-READ-AS-COMMAND', title: 'Goals that a wrong check failed are placed again at the next harvest',
  async run(ctx) {
    // OLD waits since an earlier harvest and LEFT has work left. NEW ends in this round, with the wrong words too.
    const w = world(ctx.universeRoot, 'wrong', { goals: ['OLD', 'LEFT', 'NEW'].map(id => ({ ...goal(id, 'placed', id.toLowerCase()), files: undefined })),
      batches: ['OLD', 'LEFT', 'NEW'].map(id => batchRow(id.toLowerCase(), [id])), hosts: ['h1', 'h2'] });
    const file = join(w.dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8'));
    const now = w.d('at', 0).now.toISOString();
    for (const [id, summary] of [['OLD', WRONGLY], ['LEFT', REALLY]] as const) {
      Object.assign(ledger.goals[id], { status: 'autopsy', summary, wait: { code: 'cause-unnamed', since: now, at: now, why: 'Awaiting RUN-DOCTOR cause', asked: true } });
      ledger.batches[id.toLowerCase()].state = 'done';
    }
    writeFileSync(file, JSON.stringify(ledger));
    w.seen.ended.push('new');
    const base = w.d('ports').ports;
    const ports = { ...base, mail: () => true, readBatch: (_h: string, batch: string) => batch === 'new' && w.seen.ended.includes(batch)
      ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'NEW', state: 'failed', summary: WRONGLY.replaceAll('fleet/OLD', 'fleet/NEW') }] }) : null } as unknown as ConductorPorts;
    await walkConductorGraph({ ...w.d('round', 1), ports });
    const rows = w.goals(), seen = Object.fromEntries(['OLD', 'LEFT', 'NEW'].map(id => [id, [rows[id]?.status, rows[id]?.wait?.code ?? null, rows[id]?.attempts, rows[id]?.cls, rows[id]?.why]]));
    ctx.recorder.event('scene.read.as.command', { seen, launched: w.seen.launched });
    for (const id of ['OLD', 'NEW']) if (!['verified', 'placed'].includes(rows[id]?.status ?? '') || rows[id]?.wait) return simWorldFailure(`${id} still waits: ${JSON.stringify(seen)}`);
    if (['verified', 'placed'].includes(rows.LEFT?.status ?? '') || w.seen.launched.some(x => x.includes('LEFT'))) return simWorldFailure(`work that is really left was placed again too: ${JSON.stringify(seen)}`);
    return { ok: true };
  },
}];
