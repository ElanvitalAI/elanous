// Exercise the real HEAL server entry with fake inventory and a synchronously stuck host retirement.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healServers } from '../../../guardian/heal-servers.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';

export async function replaySyncBlock(root: string) {
  mkdirSync(root, { recursive: true });
  const ledger = resourceLedgerPath(root), now = new Date();
  const host = 'spot-aws-12260459-3889fa38';
  recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
    id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'off',
    meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
  } }], ledger);
  const census = join(root, 'host-registry/reconcile');
  mkdirSync(census, { recursive: true });
  writeFileSync(join(census, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [],
    matches: [{ host, provider: 'aws', id: 'instance-a', state: 'RUNNING' }],
    drift: [{ kind: 'retired-still-running', host, provider: 'aws' }] }));
  const hostModule = new URL('../../../guardian/host-sanity.ts', import.meta.url).href;
  const incidentModule = new URL('../../../kit/incident/index.ts', import.meta.url).href;
  const check = join(root, 'blocked-check.ts'), next = join(root, 'next.ts');
  const started = join(root, 'blocked.pid'), report = join(root, 'downstream-report.json');
  writeFileSync(check, `import { sanityTick } from ${JSON.stringify(hostModule)};
import { loadIncidentPolicy } from ${JSON.stringify(incidentModule)};
import { writeFileSync } from 'node:fs';
await sanityTick({ root: ${JSON.stringify(root)}, ledger: ${JSON.stringify(ledger)}, now: new Date(${JSON.stringify(now.toISOString())}),
  apply: true, budgetMs: 2000, io: { stateRoot: ${JSON.stringify(root)}, policy: loadIncidentPolicy().policy! },
  federation: () => ({ hosts: [], seats: {}, path: ${JSON.stringify(root)} }), panes: () => [],
  retire: async () => { writeFileSync(${JSON.stringify(started)}, String(process.pid)); while (true) {} } });`);
  writeFileSync(next, `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const started = ${JSON.stringify(started)}, report = ${JSON.stringify(report)};
const deadline = Date.now() + 7000;
while (!existsSync(started) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
if (!existsSync(started)) throw Error('blocked check never started');
const pid = Number(readFileSync(started, 'utf8')); process.kill(pid, 0);
writeFileSync(report, JSON.stringify({ outcome: 'ok', blockedPid: pid }));
console.log(JSON.stringify({ outcome: 'ok' }));`);
  const limit = 9000;
  writeFileSync(join(root, 'recipes.yaml'), JSON.stringify({
    'guardian-host-sanity': { command: 'bun "$SCENE_CHECK"', timeout_ms: limit },
    'host-room-list': { command: 'bun "$SCENE_NEXT"', timeout_ms: limit },
  }));
  const begin = Date.now();
  const result = await healServers(['guardian-host-sanity', 'host-room-list'], root,
    { ...process.env, SCENE_CHECK: check, SCENE_NEXT: next });
  const elapsed = Date.now() - begin;
  assert.ok(existsSync(started), 'the real sanityTick reached the blocking retirement');
  assert.ok(existsSync(report), 'downstream report was written while the blocked process was alive');
  const pid = Number(readFileSync(started, 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), { outcome: 'ok', blockedPid: pid });
  assert.equal(result.steps['host-room-list']?.outcome, 'ok');
  assert.equal(result.steps['guardian-host-sanity']?.outcome, 'fail');
  assert.equal(result.steps['guardian-host-sanity']?.why, 'cut at 9000 ms');
  assert.equal(result.outcome, 'fail');
  assert.ok(elapsed < 16000, `cleanup took ${elapsed} ms`);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  return { result, elapsed, pid };
}
