import { join, dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { MsgStore } from '../../../msg/msg-store.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createBody as watchers } from '../../../loop-agent/bodies/watchers-check.js';
import { liveDeps as silence } from '../../../loop-agent/bodies/silence-watch.js';
import { liveDeps as autopsy } from '../../../loop-agent/bodies/autopsy.js';
import { cellBlocksPath } from '../../../steward/space/cell-block.js';
import type { CellBlockRow } from '../../../steward/space/cell-block.js';
import type { BodyEnv } from '../../../loop-agent/registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const policies = (name: string) => (readGraphFile(join(import.meta.dir, `../../../../graphs/triggers/${name}-agent.yaml`)) as { body: { policies: Record<string, number> } }).body.policies;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-HEART-COUNTS-RIGHT', title: 'Delay and blocks count what they name',
  async run(ctx) {
    const errors: string[] = [];
    const now = new Date('2026-12-24T12:00:00Z');
    const lags = ['old', 'one', 'two', 'three', 'four'].map((graphId, i) => ({ graphId, inFlightSec: null, timeoutSec: 60, launchDelaySec: 100, lastStatus: 'done' as const, late: true, startedAt: `2026-12-24T11:0${i}:00.000Z` }));
    const env = { stateRoot: ctx.universeRoot, card: { supervisor: 'OP' } } as BodyEnv;
    const deps = { beats: () => [], cardIds: () => ['old'], triggerIds: () => new Set<string>(), retiredIds: () => new Set(['old']), sourceHead: () => null, triggerLags: () => lags };
    const observation = await withPolicies(policies('watchers-check'), async () => watchers(env, deps).observe({ now } as never));
    const line = observation.facts.find(f => f.includes('트리거 지연')) ?? '';
    if (!line.includes('4/4') || !['four', 'three', 'two'].every(x => line.includes(x)) || /\bold\b/u.test(line) || /\bone\b/u.test(line)) errors.push(`C1: ${line}`);
    const broken = await withPolicies(policies('watchers-check'), async () => watchers(env, { ...deps, beats: () => null }).observe({ now } as never));
    if (broken.kpi !== null) errors.push(`E1: ${broken.kpi}`);
    const rows: CellBlockRow[] = [];
    for (let i = 0; i < 3; i++) {
      const at = `2026-12-24T10:0${i}:00Z`;
      rows.push({ op: 'block', at, version: 'v1', cell: 'CELL', by: 'HAND', on: 'TC', reason: 'same' });
      rows.push({ op: 'resume', at: `2026-12-24T11:0${i}:00Z`, version: 'v1', cell: 'CELL', by: 'HAND', on: 'TC', reason: 'done' });
    }
    const blocks = cellBlocksPath(ctx.universeRoot);
    mkdirSync(dirname(blocks), { recursive: true });
    writeFileSync(blocks, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const result = await withPolicies(policies('autopsy'), async () => autopsy(ctx.universeRoot, () => '[]').deaths(now));
    const deaths = result.deaths.filter(death => death.kind === 'hand-raise');
    if (deaths.length !== 1 || deaths[0]?.repeat !== 3) errors.push(`C2 blocks: ${JSON.stringify(deaths)}`);
    const db = join(ctx.universeRoot, 'mail.db');
    const store = new MsgStore(db);
    const request = store.post({ from: 'OP', to: 'TC', body: 'request', intent: 'request', kind: 'request', needsAck: true });
    store.post({ from: 'TC', to: 'OP', body: 'automatic', replyTo: request.id, refs: ['block-answer:CELL'] });
    store.close();
    const overdue = await withPolicies(policies('silence-watch'), async () => silence(ctx.universeRoot, 'SILENCE-WATCH', db).overdue(new Date(Date.now() + 60 * 60_000), 30));
    if (!overdue?.some(r => r.id === request.id)) errors.push('C2: automatic answer counted as reply');
    return errors.length ? simWorldFailure(errors.join('\n')) : { ok: true };
  },
}];
