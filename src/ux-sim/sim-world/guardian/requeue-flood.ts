import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardianDef } from '../../../guardian-agent/def.js';
import { fireReceiptsPath, runFire, type FireRow } from '../../../kit/fire/index.js';
import type { SimWorldScenario } from '../types.js';

export const requeueFloodScenario: SimWorldScenario = {
  id: 'input-flood-no-self-feedback',
  title: 'Pregate requeue flood does not reduce the test cap',
  async run(ctx) {
    const root = ctx.universeRoot;
    const desk = join(root, 'gate-desk');
    mkdirSync(desk, { recursive: true });
    const spec = guardianDef({ fresh: true }).subs.find(s => s.id === 'neuron')?.fire;
    if (!spec) return { ok: false, diff: 'guardian neuron fire policy missing' };
    const start = Date.parse('2026-12-03T01:00:00.000Z');
    let testCap = 8;
    const initialCap = testCap;
    const actions: string[] = [];
    const recipients: string[] = [];
    const seenCauses: string[] = [];
    for (let m = 0; m <= 40; m++) {
      if (m <= 6) for (let k = 0; k < 3; k++) {
        appendFileSync(join(desk, 'events.jsonl'), JSON.stringify({
          at: new Date(start + m * 60_000 + k * 1_000).toISOString(),
          ev: 'requeued', key: `pregate-${m}-${k}`, host: 'host-a', why: 'infra host busy',
        }) + '\n');
      }
      const now = new Date(start + m * 60_000 + 59_000);
      const result = runFire(spec, {
        stateRoot: root, agent: 'guardian', sub: 'neuron', now,
        rows: (kind): FireRow[] | null => kind === 'host' ? [{ id: 'host-a', facts: { ratio: 0.3 } }] : null,
        act: (port) => {
          actions.push(port);
          // This is the test-ceiling actuator: input-cut would shrink the limit.
          if (port === 'input-cut') testCap = Math.max(1, Math.floor(testCap / 2));
          return { ok: true, line: `${port} done` };
        },
        post: (_key, to) => { recipients.push(to); return recipients.length; },
      });
      seenCauses.push(...result.fired.map(f => f.cause));
    }
    const receiptPath = fireReceiptsPath(root, 'guardian');
    const receiptActions: string[] = existsSync(receiptPath)
      ? readFileSync(receiptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line).action).filter(Boolean)
      : [];
    ctx.recorder.event('guardian.requeue-flood', { initialCap, testCap, actions, recipients, seenCauses, receiptActions });
    const ok = seenCauses.includes('requeue-flood') && !seenCauses.includes('input-flood')
      && testCap === initialCap && !actions.includes('input-cut')
      && recipients.includes('COS') && receiptActions.includes('capacity-proposal')
      && !receiptActions.includes('input-cut');
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ initialCap, testCap, actions, recipients, seenCauses, receiptActions }) };
  },
};
