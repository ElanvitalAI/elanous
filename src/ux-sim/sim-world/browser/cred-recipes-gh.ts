// CRED-RECIPES-GH — GitHub-shaped credential recipe renewal, repair row, 2FA handoff, and ledger extension rollback
import assert from 'node:assert/strict';
import { parse } from 'yaml';

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { flushCards, kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const world = parse(readFileSync(join(import.meta.dir, '../supervisors/cred-recipes-gh-world.yaml'), 'utf8'));
const host = new URL(world.issueUrl).hostname;

const NOW = new Date('2026-12-21T12:00:00.000Z');
const EXPECTED_EXTENDED_AT = '2027-01-20T12:00:00.000Z';
const CANARY_SECRET = 'synthetic-secret-value';

async function setupVaultCase(root: string, id: string, recipes: unknown) {
  const vaultDir = join(root, 'vault');
  const ownerHost = hostname().split('.')[0]!;
  const vault = createVaultStore({
    vaultDir,
    now: () => NOW,
    emit: () => {},
    writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) },
  });
  await vault.upsertMeta({ id, ownerHost, provider: 'github', kind: 'static', rotateEveryDays: 30, expiresAt: NOW.toISOString() });
  if (typeof recipes === 'string') {
    writeFileSync(join(vaultDir, 'renewal-recipes.json'), recipes);
  } else {
    writeFileSync(join(vaultDir, 'renewal-recipes.json'), JSON.stringify(recipes));
  }
  return { vault, vaultDir };
}

function readRenewalRows(vaultDir: string) {
  const ledger = join(vaultDir, 'renewals');
  if (!existsSync(ledger)) return [];
  return readdirSync(ledger)
    .filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(join(ledger, f), 'utf8')));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CRED-RECIPES-GH',
    title: 'GitHub-shaped credential recipe renewal, repair row, 2FA handoff, and ledger extension rollback',
    async run(ctx) {
      const t0 = Date.now();
      try {
        // 1. U1 / C1: Synthetic credential-expiry -> renewal graph -> stored + ledger extension row
        {
          const stateRoot = join(ctx.universeRoot, `s${ctx.seed}-stored`);
          mkdirSync(stateRoot, { recursive: true });
          const id = `site:${host}:ACCESS_TOKEN`;
          const url = world.issueUrl;
          const { vault, vaultDir } = await setupVaultCase(stateRoot, id, [
            { name: id, url, selector: '#issued', fill: { selector: '#password' } },
          ]);
          const calls: string[] = [];
          const cards: string[] = [];
          setDesktopBrowserDeps({
            home: () => stateRoot,
            readDir: () => ['browser-bridge.json'],
            readText: () => JSON.stringify(world.bridge),
            fetchImpl: async (path, init) => {
              const action = path.split('/').at(-1)!;
              calls.push(action);
              const args = JSON.parse(String(init.body));
              if (action === 'state') return Response.json({ ok: true, approved: args.secretRef === id });
              if (action === 'open') return Response.json({ ok: true, url: new URL(url).origin });
              if (action === 'fill' && args.secretRef === `site:${host}:password`) {
                return Response.json({ ok: true, operation: 'fill', site: new URL(url).origin, secretRef: args.secretRef });
              }
              if (action === 'capture' && args.secretRef === id) {
                await vault.putValue(id, CANARY_SECRET);
                return Response.json({ ok: true, operation: 'capture', site: new URL(url).origin, secretRef: id });
              }
              return Response.json({ ok: false });
            },
          });
          try {
            const ports = kitPorts(stateRoot);
            ports.now = () => NOW;
            ports.creds = () => [];
            ports.card = (_key, body) => { cards.push(body); };
            runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, stateRoot, ports);
            await flushCards();
            const rows = readRenewalRows(vaultDir);
            assert.deepEqual(calls, ['state', 'open', 'fill', 'capture']);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].outcome, 'stored');
            assert.equal(rows[0].extendedTo, EXPECTED_EXTENDED_AT);
            const item = vault.list().find(i => i.id === id)!;
            assert.equal(item.expiresAt, EXPECTED_EXTENDED_AT);
            assert.equal(item.generation, 1);
            assert.equal(await vault.getValue(id), CANARY_SECRET);
            assert.equal(cards.length, 0);
            assert.equal(JSON.stringify(rows).includes(CANARY_SECRET), false);
          } finally {
            await flushCards();
            setDesktopBrowserDeps(null);
            rmSync(stateRoot, { recursive: true, force: true });
          }
        }

        // 2. E1a: 2FA wall during renewal -> human node card, no repair row
        {
          const stateRoot = join(ctx.universeRoot, `s${ctx.seed}-2fa`);
          mkdirSync(stateRoot, { recursive: true });
          const id = `site:${host}:ACCESS_TOKEN`;
          const url = world.issueUrl;
          const { vault, vaultDir } = await setupVaultCase(stateRoot, id, [
            { name: id, url, selector: '#issued' },
          ]);
          const calls: string[] = [];
          const cards: string[] = [];
          setDesktopBrowserDeps({
            home: () => stateRoot,
            readDir: () => ['browser-bridge.json'],
            readText: () => JSON.stringify(world.bridge),
            fetchImpl: async (path, init) => {
              const action = path.split('/').at(-1)!;
              calls.push(action);
              const args = JSON.parse(String(init.body));
              if (action === 'state') return Response.json({ ok: true, approved: args.secretRef === id });
              if (action === 'open') return Response.json({ ok: true, url: new URL(url).origin, otpCode: true });
              if (action === 'handoff') return Response.json({ ok: true });
              return Response.json({ ok: false });
            },
          });
          try {
            const ports = kitPorts(stateRoot);
            ports.now = () => NOW;
            ports.creds = () => [];
            ports.card = (_key, body) => { cards.push(body); };
            runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, stateRoot, ports);
            await flushCards();
            const rows = readRenewalRows(vaultDir);
            assert.deepEqual(calls, ['state', 'open', 'handoff']);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].outcome, 'handoff');
            assert.equal(cards.length, 1);
            assert.equal(existsSync(join(stateRoot, 'recipe-friction.jsonl')), false);
            assert.equal(vault.list().find(i => i.id === id)!.expiresAt, NOW.toISOString());
          } finally {
            await flushCards();
            setDesktopBrowserDeps(null);
            rmSync(stateRoot, { recursive: true, force: true });
          }
        }

        // 3. E1b: Broken recipe -> repair row + handoff
        {
          const stateRoot = join(ctx.universeRoot, `s${ctx.seed}-broken`);
          mkdirSync(stateRoot, { recursive: true });
          const id = `site:${host}:ACCESS_TOKEN`;
          const { vault, vaultDir } = await setupVaultCase(stateRoot, id, '{broken-json');
          const cards: string[] = [];
          try {
            const ports = kitPorts(stateRoot);
            ports.now = () => NOW;
            ports.creds = () => [];
            ports.card = (_key, body) => { cards.push(body); };
            runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, stateRoot, ports);
            await flushCards();
            const rows = readRenewalRows(vaultDir);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].outcome, 'repair');
            assert.equal(cards.length, 1);
            const frictionPath = join(stateRoot, 'recipe-friction.jsonl');
            assert.equal(existsSync(frictionPath), true);
            const friction = JSON.parse(readFileSync(frictionPath, 'utf8').trim());
            assert.equal(friction.reason, 'recipe-failed');
            assert.equal(friction.outcome, 'failed');
            assert.ok(String(friction.candidate?.id).startsWith('BROWSER-REPAIR-'));
            assert.equal(vault.list().find(i => i.id === id)!.expiresAt, NOW.toISOString());
          } finally {
            await flushCards();
            rmSync(stateRoot, { recursive: true, force: true });
          }
        }

        // 4. E1c: Ledger extension failure -> rollback to handoff + original expiry preserved
        {
          const stateRoot = join(ctx.universeRoot, `s${ctx.seed}-rollback`);
          mkdirSync(stateRoot, { recursive: true });
          const id = `site:${host}:ACCESS_TOKEN`;
          const url = world.issueUrl;
          const { vault, vaultDir } = await setupVaultCase(stateRoot, id, [
            { name: id, url, selector: '#issued' },
          ]);
          const cards: string[] = [];
          setDesktopBrowserDeps({
            home: () => stateRoot,
            readDir: () => ['browser-bridge.json'],
            readText: () => JSON.stringify(world.bridge),
            fetchImpl: async (path, init) => {
              const action = path.split('/').at(-1)!;
              const args = JSON.parse(String(init.body));
              if (action === 'state') return Response.json({ ok: true, approved: args.secretRef === id });
              if (action === 'open') return Response.json({ ok: true, url: new URL(url).origin });
              if (action === 'capture' && args.secretRef === id) {
                // Simulate concurrent metadata conflict so ledger extension fails immediately.
                const indexPath = join(vaultDir, 'index.json');
                const meta = JSON.parse(readFileSync(indexPath, 'utf8'));
                meta.items[0].kind = 'oauth';
                writeFileSync(indexPath, JSON.stringify(meta));
                return Response.json({ ok: true, operation: 'capture', site: new URL(url).origin, secretRef: id });
              }
              return Response.json({ ok: false });
            },
          });
          try {
            const ports = kitPorts(stateRoot);
            ports.now = () => NOW;
            ports.creds = () => [];
            ports.card = (_key, body) => { cards.push(body); };
            runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, stateRoot, ports);
            await flushCards();
            const rows = readRenewalRows(vaultDir);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].outcome, 'handoff');
            assert.equal(rows[0].rollback, true);
            assert.equal(cards.length, 1);
            assert.equal(vault.list().find(i => i.id === id)!.expiresAt, NOW.toISOString());
          } finally {
            await flushCards();
            setDesktopBrowserDeps(null);
            rmSync(stateRoot, { recursive: true, force: true });
          }
        }

        ctx.recorder.event('cred-recipes-gh.green', { seed: ctx.seed, cases: 4 });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, timeMs: Date.now() - t0 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('CRED-RECIPES-GH failed', String(error));
      }
    },
  },
];
