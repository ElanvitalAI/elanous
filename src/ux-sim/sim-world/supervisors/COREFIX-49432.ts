import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import type { SimWorldScenario } from '../types.js';
import { ownerWorld, PRS } from './GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49432',
  title: 'An interrupted recovery hands its last stranded tip to the supervisor',
  async run(ctx) {
    const policy = loadRepairOwnerPolicy();
    const tip = '92247781ed8f';
    const failures: string[] = [];
    for (const [kind, stranded] of [['timeout', true], ['lease-lost', true], ['timeout', false], ['lease-lost', false]] as const) {
      const root = join(ctx.universeRoot, `corefix-${kind}-${stranded}`);
      const notices: string[] = [];
      const world = ownerWorld(root, { onlyPr: PRS.fleet.info.number, shippedPolicy: true, notice: (_to, text) => notices.push(text) });
      const put = (stamp: string, state: string, summary: string) => {
        const batch = `rro-${PRS.fleet.info.number}-${PRS.fleet.info.head.slice(0, 8)}-${stamp}`;
        const dir = join(root, policy.launch.dir, batch);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'batch.log'), JSON.stringify({ plan: { placement: { mode: 'placed', host: 'msb1' } }, envelopes: [{ id: 'g', state, summary }] }));
      };
      if (stranded) put('20261215000000', 'failed', `msb1: incomplete blocked · repair: stranded self-impl/x ${tip} — not on fleet/x · the run did not end done — not pushed (run: terminal gate-failed (failed))`);
      const count = kind === 'timeout' ? policy.timeout.retries + 1 : policy.leaseLost.maxRelaunches + 1;
      for (let i = 0; i < count; i++) put(`202612150${i + 1}0000`, kind === 'timeout' ? 'timeout' : 'failed', kind === 'timeout' ? 'worker: wallclock-cap: 90 min · incomplete blocked' : 'worker lease expired: worker connection closed · no reachable census host remains');
      const tick = await world.tick('green');
      const card = world.card(PRS.fleet.info.number);
      const rows = readFileSync(join(root, 'land-graph', 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const row = rows.find(r => r.id === card?.repair?.row);
      for (const [part, text] of [['card', String(row?.ref ?? '')], ['notice', notices.join(' ')]] as const) {
        const present = text.includes(tip) && text.includes('msb1');
        if (card?.repair?.s !== 'handed' || (stranded ? !present : text.includes('last recovery'))) {
          for (const claim of stranded ? ['C1', 'E1'] : ['E1']) failures.push(`${kind}-${claim}-${part}: expected handed ${stranded ? `${tip} on msb1` : 'without recovery'}; observed ${text || 'missing'}`);
        }
      }
      if (notices.length !== 1 || !tick.owners?.some(o => o.pr === PRS.fleet.info.number && o.kind === 'handoff') || (stranded && ![String(row?.ref ?? ''), notices[0] ?? ''].every(text => text.includes(tip) && text.includes('msb1')))) failures.push(`${kind}-U1: expected tick handoff with ${stranded ? `${tip} on msb1 and ` : ''}1 notice; observed card ${row?.ref ?? 'missing'}, notices ${JSON.stringify(notices)}`);
      ctx.recorder.event(`handoff-${kind}`, { card, row, notices, owners: tick.owners });
    }
    return failures.length ? { ok: false, reason: 'recovery handoff missing', diff: failures.join('\u2028') } : { ok: true };
  },
}];
