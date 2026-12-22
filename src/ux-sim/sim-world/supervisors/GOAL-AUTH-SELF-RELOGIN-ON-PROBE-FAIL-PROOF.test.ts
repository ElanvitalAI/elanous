// Test universe: real readiness graph entry → browser dispatcher → private device flow → ledger.
// Process lifecycle is delegated unchanged to AUTH-DEVICE-CODE (no new spawn/setsid/fork/reaper/FD code).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { JSDOM } from 'jsdom';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readTriggerDecl, shippedTriggerFiles } from '../../../loops/trigger-registry.js';
import { parse } from 'yaml';
import { deviceTimeout, deviceAttemptCap, devicePolicy, type Recipe } from '../../../auth/device.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { authChecks, authProbeScript, pendingExpiry, wantedAuth } from '../../../kit/host-readiness/auth-restore.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { tagError, loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { authStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';

for (const [provider, scene] of [['grok', 'restore'], ['gh', 'restore'], ['codex', 'restore'], ['grok', 'passkey'], ['grok', 'captcha'], ['grok', 'false-success'], ['grok', 'bridge-error'], ['grok', 'unreachable']] as const) {
  test(`AUTH-SELF-RELOGIN-ON-PROBE-FAIL: ${provider}/${scene}`, async () => {
    const f = rig(), policy = loadReadinessPolicy();
    const saved = devicePolicy.providers[provider]!;
    const id = Object.keys(authChecks).find(id => authChecks[id] === provider)!;
    const host = devicePolicy.local_hosts[0]!, secret = 'ABCD-EFGH';
    const marker = join(f.home, 'approved'), script = join(f.home, 'provider.cjs');
    const ledger = resourceLedgerPath(f.home);
    const old = process.env.RESOURCE_FACTS_LEDGER; process.env.RESOURCE_FACTS_LEDGER = ledger;
    recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN',
      actor: { id: `host:${host}`, kind: 'host', host, registered: true, mode: 'owner',
        meta: { roles: provider === 'gh' ? ['review'] : ['hand'], tags: provider === 'gh' ? [] : [`body:${provider}=needs-login`], registryState: 'active', registryHealth: 'ready' } } }], ledger);
    writeFileSync(script, `const fs = require('node:fs');
      if (process.argv[2] === 'status') { console.log('signed in'); process.exit(0); }
      fs.writeFileSync(${JSON.stringify(marker + '.argv')}, JSON.stringify(process.argv));
      console.log(${JSON.stringify(saved.allowed_origins[0] + '/device')}); console.log(${JSON.stringify(secret)});
      const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(marker)})) { clearInterval(t); process.exit(fs.readFileSync(${JSON.stringify(marker)}, 'utf8') === 'signed in' ? 0 : 1); } }, 10);
    `);
    devicePolicy.providers[provider] = { ...saved, command: [process.execPath, script, 'login'], status: [process.execPath, script, 'status'], signed_in: '^signed in' } satisfies Recipe;
    const dom = new JSDOM(`<body>${['passkey', 'captcha'].includes(scene) ? scene : ''}<input name="user_code"><button>${saved.buttons.at(-1)}</button></body>`, { url: saved.allowed_origins[0] + '/device', runScripts: 'outside-only' });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
    dom.window.document.querySelector('button')!.addEventListener('click', () => writeFileSync(marker, 'signed in'));
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'fixture' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('const r =')) {
        const value = dom.window.eval(String(params!.expression));
        if (value === 'handoff') writeFileSync(marker, 'denied');
        return { result: { value } };
      }
    };
    const calls: unknown[] = []; let probes = 0; let externallyRestored = false; let clock = Date.now();
    const sweep = () => authStep(f.home, { policy, done: null, tipEpoch: null, now: () => new Date(clock),
      hosts: resourceFacts({ ledgerPath: ledger, fresh: true }).hosts.filter(h => h.host === host),
      tabRoots: { root: f.home, seatRoot: f.home },
      authDoor: async (p, h) => {
        calls.push({ provider: p, host: h });
        if (scene === 'bridge-error') throw Error(secret);
        return f.pane.agentAction('deviceauth', { provider: p, host: h });
      },
      ssh: async (_h, command) => {
        probes++; expect(command).toContain(id); expect(command).not.toContain(secret);
        const green = externallyRestored || scene === 'restore' && existsSync(marker);
        return { status: scene === 'unreachable' ? 255 : 0, stdout: `gh_auth=ok\nbrain_login=ok\n${id}=${green ? 'ok' : 'missing'}`, stderr: '', startMs: Date.now(), endMs: Date.now() };
      }, writeRows: rows => liveWriteRows(rows, ledger) });
    try {
      await sweep();
      const first = readFileSync(join(f.home, 'host-readiness/last.json'), 'utf8');
      if (scene === 'restore') expect(first).toContain(`${id}:restored`);
      for (let tick = 0; tick < deviceAttemptCap(); tick++) { if (scene === 'bridge-error') clock += pendingExpiry(); await sweep(); }
      const fact = resourceFacts({ ledgerPath: ledger, fresh: true }).hosts.find(h => h.host === host)!;
      for (const tag of fact.tags ?? []) expect(tagError(tag, loadHostTagSchema())).toBeNull();
      const report = readFileSync(join(f.home, 'host-readiness/last.json'), 'utf8');
      expect(fact.tags?.includes('capability:' + id.replaceAll('_', '-'))).toBe(scene === 'restore');
      if (scene === 'restore') { expect(calls).toHaveLength(1); expect(probes).toBe(deviceAttemptCap() + 2); expect(fact.readiness?.passed).toContain(id); }
      else if (scene === 'unreachable') expect(calls).toHaveLength(0);
      else {
        expect(calls).toHaveLength(['passkey', 'captcha'].includes(scene) ? 1 : deviceAttemptCap());
        const db = new Database(join(f.home, 'msg/messages.db'), { readonly: true });
        try {
          const cards = db.query('SELECT body FROM msg_messages WHERE sender = ?').all('HEAL') as { body: string }[];
          expect(cards).toHaveLength(1);
          expect(cards[0]!.body).toContain(['passkey', 'captcha'].includes(scene) ? 'browser-approval' : scene === 'bridge-error' ? 'daily-cap' : 're-probe');
          expect(JSON.stringify(cards)).not.toContain(secret);
          if (scene === 'passkey') {
            externallyRestored = true; await sweep();
            externallyRestored = false; await sweep(); await sweep();
            expect(calls).toHaveLength(2);
            expect(db.query('SELECT body FROM msg_messages WHERE sender = ?').all('HEAL')).toHaveLength(2);
          }
        } finally { db.close(); }
      }
      expect(JSON.stringify([calls, report, f.logs])).not.toContain(secret);
      const dir = join(f.home, 'host-readiness/auth');
      if (existsSync(dir)) for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), 'utf8')).not.toContain(secret);
      if (existsSync(marker + '.argv')) expect(readFileSync(marker + '.argv', 'utf8')).not.toContain(secret);
      // Both legacy readiness doors are selected from policy, not hardcoded recovery branches.
      expect(wantedAuth({ ...fact, roles: ['review'], tags: [] }, policy)).toEqual(expect.arrayContaining(['gh_auth', 'brain_login']));
    } finally {
      devicePolicy.providers[provider] = saved; FakeWc.hook = null; dom.window.close();
      if (old === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = old;
      resetResourceFactsCache(); rmSync(f.home, { recursive: true, force: true });
    }
  }, 15000);
}

test('the shipped HEAL auth trigger has a separate browser-sized clock and real command', () => {
  const root = resolve(import.meta.dir, '../../../..');
  const file = 'graphs/triggers/auth-capability-restore.yaml';
  expect(shippedTriggerFiles(root)).toContain(file);
  const trigger = readTriggerDecl(file, root);
  expect(trigger.lane).not.toBe('reflex');
  const recipe = parse(readFileSync(join(root, 'graphs/triggers/recipes.yaml'), 'utf8'))['auth-capability-restore'];
  expect(recipe.command).toContain('host-readiness.ts" auth');
  expect(recipe.timeout_ms).toBeGreaterThan(2 * deviceTimeout() + 6 * loadReadinessPolicy().sweep.probeTimeoutS * 1000);
});

test('provider probe keeps output private and rejects a failing CLI even with success text', () => {
  const provider = 'grok', saved = devicePolicy.providers[provider]!;
  const fact: Parameters<typeof authProbeScript>[0] = { host: 'synthetic-auth', source: 'ledger', state: 'active', roles: [], tags: ['body:grok=needs-login'],
    paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 1, note: null };
  try {
    for (const code of [0, 1]) {
      devicePolicy.providers[provider] = { ...saved, status: [process.execPath, '-e', `console.log("signed in"); console.error("synthetic-private-output"); process.exit(${code})`], signed_in: '^signed in' };
      const r = spawnSync('bash', ['-c', authProbeScript(fact, loadReadinessPolicy())], { env: process.env, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(`brain_login:grok=${code === 0 ? 'ok' : 'missing'}`);
      expect(r.stderr).toBe('');
    }
  } finally { devicePolicy.providers[provider] = saved; }
});
