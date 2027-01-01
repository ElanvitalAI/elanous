// GOAL-CASE-REPAIR-98F7731B-22561-1-PROOF — Review room follows review placement capacity rules instead of batch CPU-load limit
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveFleetRoom } from './src/kit/review-loop/fleet.ts';
import { recordWorldEvents } from './src/resource-ledger/resource-ledger.ts';
import { writeHost } from './src/resource-ledger/host-registry.ts';
import { liveWriteRows } from './src/kit/host-readiness/live.ts';
import { liveReadinessGate } from './src/kit/host-readiness/index.ts';
import { resetResourceFactsCache } from './src/kit/resource-facts/index.ts';

const root = process.env.ELANOUS_STATE_DIR, ledger = process.env.RESOURCE_FACTS_LEDGER, now = Date.now(), at = new Date(now).toISOString(), failures = [];
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const hosts = [
  { host: 'busy-cpu', load1: 40, mem: 256, diskGb: 88, tags: ['role:review', 'role:gate', 'billing:owned', 'capability:userns'], health: 'ready' },
  { host: 'idle-judge', load1: 1, mem: 256, diskGb: 88, tags: ['role:gate', 'billing:owned', 'capability:userns'], health: 'ready' },
  { host: 'closed-seat', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' },
  { host: 'exhausted-seat', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' },
  { host: 'low-mem', load1: 1, mem: 2, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' },
  { host: 'low-disk', load1: 1, mem: 256, diskGb: 1, tags: ['role:review', 'billing:owned'], health: 'ready' },
  { host: 'ineligible', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'standby' },
];
writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h.host, { paid: false }])) }));
for (const h of hosts) {
  const added = writeHost({ op: 'add', host: h.host, by: 'GUARDIAN', health: h.health, reason: 'SimKit', addTags: h.tags }, { ledgerPath: ledger, now: new Date(now - 1) });
  want('host added: ' + h.host, added.result === 'applied', added);
}
recordWorldEvents(hosts.map(h => ({
  event: 'world-actor', at, by: 'GUARDIAN',
  actor: { id: 'host:' + h.host, kind: 'host', mode: 'owner', host: h.host, meta: { ncpu: 16, load1: h.load1, loadAt: at, memAvailGb: h.mem, diskFreeMb: h.diskGb * 1024 } },
})), ledger);
liveWriteRows(hosts.map(h => ({
  host: h.host,
  row: { at, verdict: 'ready', failed: [], passed: [...liveReadinessGate().contract.checks.keys()], repoLagH: 0, kind: 'relay' },
})), ledger, new Date(now));
mkdirSync(join(process.env.ELANOUS_SEAT_STATE, 'RES-INFRA'), { recursive: true });
writeFileSync(join(process.env.ELANOUS_SEAT_STATE, 'RES-INFRA/POOL-CAPS.json'), JSON.stringify({
  review_cap: { 'busy-cpu': 4, 'closed-seat': 0, 'exhausted-seat': 0, 'low-mem': 4, 'low-disk': 4, ineligible: 4 },
}));
mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true });
writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ at, stages: { review: { cap: 9 }, judge: { cap: 9 } } }));
resetResourceFactsCache();
const room = liveFleetRoom(root, now);
want('W1: CPU-busy review host retains 4 seats and excludes closed/low-mem/low-disk/ineligible', room.review.join(',') === 'busy-cpu,busy-cpu,busy-cpu,busy-cpu', room.review);
want('W2: judge capacity remains unchanged (CPU-busy host excluded, idle judge kept)', room.judge.length > 0 && room.judge.every(h => h === 'idle-judge'), room.judge);
const exhausted = liveFleetRoom(root, now, () => [
  { host: 'busy-cpu', cap: 4, inflight: 0 },
  { host: 'exhausted-seat', cap: 1, inflight: 1 },
]);
want('W3a: exhausted placement seats produce zero review capacity', exhausted.review.join(',') === 'busy-cpu,busy-cpu,busy-cpu,busy-cpu', exhausted.review);
writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ at, stages: { review: { cap: 2 }, judge: { cap: 9 } } }));
const capped = liveFleetRoom(root, now);
want('W3b: stage cap bounds review capacity to 2', capped.review.join(',') === 'busy-cpu,busy-cpu', capped.review);
console.log('RESULT ' + JSON.stringify(failures));
process.exit(0);
`;

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-98F7731B-22561-1-PROOF',
    title: 'Review room follows review placement capacity rules instead of batch CPU-load limit',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'review-busy-cpu');
      mkdirSync(root, { recursive: true });
      const child = spawnSync('bun', ['--eval', script], {
        cwd: resolve(import.meta.dir, '../../../..'),
        encoding: 'utf8',
        timeout: 90_000, // source: src/ux-sim/sim-world/supervisors/A-REVIEW-STARTS-ONLY-WHERE-A-SEAT-IS.ts
        env: {
          PATH: process.env.PATH,
          HOME: root,
          XDG_CONFIG_HOME: join(root, 'config'),
          XDG_CACHE_HOME: join(root, 'cache'),
          ELANOUS_STATE_DIR: root,
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_PHASE_OFF: '1',
          ELANOUS_SEAT_STATE: join(root, 'seats'),
          RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'),
          RESOURCE_FACTS_POLICY: join(root, 'policy.json'),
          ELANOUS_REVIEW_SLOT_ROOT: join(root, 'slots'),
        } as unknown as NodeJS.ProcessEnv,
      });
      const line = child.stdout?.split('\n').find(l => l.startsWith('RESULT '));
      const said = child.stderr || child.stdout || '';
      ctx.recorder.event('review.room.busy_cpu', { line: line ?? null });
      if (!line) return { ok: false, reason: 'the child gave no result', diff: `${child.status} ${said.slice(-1500)}` };
      const failures = JSON.parse(line.slice(7)) as string[];
      return failures.length ? { ok: false, reason: 'review room mismatch', diff: failures.join(' | ') } : { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...originalScenarios,
  { ...originalScenarios[0]!, id: 'GOAL-LAND-REPAIR-66450-PROOF' },
];
