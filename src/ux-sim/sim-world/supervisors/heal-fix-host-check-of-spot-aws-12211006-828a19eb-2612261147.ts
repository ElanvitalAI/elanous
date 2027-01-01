import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { healServers } from '../../../guardian/heal-servers.js';
import { join } from 'node:path';
import { seedGateMirror } from '../../../guardian/heal-gate-mirror.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12211006-828A19EB-2612261147',
  title: 'A broken mirror seed does not stop another host',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-replay');
      const badRepo = join(root, 'not-a-repository');
      mkdirSync(badRepo, { recursive: true });
      const ledger = resourceLedgerPath(root), now = new Date();
      const broken = 'spot-aws-12211006-828a19eb', good = 'other-worker';
      recordWorldEvents([broken, good].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'active', registryHealth: 'ready', roles: ['gate'], tags: ['role:gate', 'billing:spot'],
            readiness: { at: now.toISOString(), verdict: 'ready', failed: [], passed: host === broken ? ['base'] : ['base', 'gate_role', 'gate_runtime', 'pty_spawn', 'data_disk', 'gate_mirror'] } } } })), ledger);
      const asked: string[] = [];
      const tick = (hang: boolean) => sanityTick({ root, ledger, now: new Date(+now + (hang ? 600000 : 0)), apply: true, scheduled: true, budgetMs: hang ? 1200 : 10000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [broken, good], seats: {}, path: join(root, 'federation.yaml') }),
        body: (async (host: string) => { asked.push(host); return {}; }) as never,
        repair: { busy: () => false, mirror: async (host, options) => hang ? await new Promise<never>(() => {}) : seedGateMirror(host, { ...options, repo: badRepo }) } });
      const started = performance.now();
      const first = await tick(false);
      assert.ok(performance.now() - started < 12000, 'C1 failed check terminates within 12 seconds');
      assert.ok(first.errors.some(e => e.startsWith(broken + ': ') && e.includes('Need a repository to create a bundle')), 'U1 original git failure is visible for the affected host: ' + JSON.stringify(first));
      assert.ok(asked.includes(good), 'C1 unrelated host check continues');
      assert.equal(asked.filter(host => host === good).length, 1, 'C1 unrelated host runs exactly once');
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.ok(saved.failedItems[broken].why.includes('Need a repository to create a bundle'), 'U1 failure stays in the report');
      asked.length = 0;
      const startHang = performance.now();
      const timed = await tick(true);
      assert.ok(performance.now() - startHang < 3000, 'C1 hung check terminates within 3 seconds without intervention');
      assert.ok(timed.errors.some(e => e.startsWith(broken + ': ') && e.includes('over budget')), 'E1 a stuck check is recorded as over budget: ' + JSON.stringify(timed));
      assert.ok(asked.includes(good), 'E1 unrelated host continues while the check hangs');
      assert.equal(asked.filter(host => host === good).length, 1, 'E1 unrelated host runs exactly once after repeated failure');
      assert.ok(!timed.errors.some(e => e.startsWith(good + ': ')), 'E1 the healthy host is not recorded as failed');
      const savedTimeout = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.ok(savedTimeout.failedItems[broken].why.includes('over budget'), 'E1 the timeout remains in the persisted report');
      assert.equal(savedTimeout.failedItems[broken].runs, 2, 'E1 repeated host failures retain their run count');
      // The production parent runs recipes concurrently. Feed it the actual tick result as the outside
      // command's answer and a separate successful recipe; no parent scheduling logic is reproduced here.
      const recipes = join(root, 'recipes'); mkdirSync(recipes, { recursive: true });
      const answer = join(root, 'sanity-answer.json');
      writeFileSync(answer, JSON.stringify({ outcome: first.outcome, why: first.errors.join(' · ') }));
      writeFileSync(join(recipes, 'recipes.yaml'), JSON.stringify({
        'guardian-host-sanity': { command: `cat ${JSON.stringify(answer)}`, timeout_ms: 3000 },
        'host-room': { command: `printf '{"outcome":"ok"}\\n'`, timeout_ms: 3000 },
      }));
      const line = await healServers(['guardian-host-sanity', 'host-room'], recipes);
      assert.equal(line.outcome, 'ok', 'C1 parent line completes after recorded host failure');
      assert.equal(line.steps['host-room']?.outcome, 'ok', 'C1 other parent recipe completes');
      assert.ok(line.steps['guardian-host-sanity']?.why?.includes('Need a repository to create a bundle'), 'U1 parent keeps failure visible');
      ctx.recorder.event('host-check.replay', { errors: first.errors, timeout: timed.errors, asked, line });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
