// VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN):
// Verifies the live `budget-over` guard wired from `graphs/policies/agent-rights/coordinator.yaml`
// through `liveProfilePorts` -> `judgeVmStartBudget` (`graphs/policies/vm-budget.yaml`) -> Guardian voice:
//   - 2,000,000 + 50,000 = 2,050,000 <= 3,000,000 -> allowed under Guardian action rights (0 cards)
//   - 2,350,000 + 150,000 = 2,500,000 (>80%) -> allowed + OP warning card
//   - 2,900,000 + 200,000 = 3,100,000 (>100%) -> denied (exec=0) + OP/CEO decision card
//   - catalog host lookup (from catalog) + fail-closed on unknown VM or missing policy
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendVmSpendRow } from '../budget-meter/vm-monthly-cap.js';
import { evaluateVmBudgetGuard, liveProfilePorts, parseVmStartBudgetCommand } from './live.js';
import { agentRightsFor, runProfileCommand, type ProfilePorts } from './profile.js';
import { guardianVoiceTurn } from '../../guardian-agent/voice.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { recordWorldEvents, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import type { CommandTable } from '../elan-organ/action-commands.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const NOW = new Date(Date.UTC(2026, 11, 10, 12, 0, 0));
const PAID_CATALOG_HOST = { host: 'metered-vm', kind: 'cloud', ramGiB: 64, cpu: 8, ratePerHourUsd: 1, source: 'discovered' } as const;
const catalog = [PAID_CATALOG_HOST];
const SYNTHETIC_VM = 'burst-vm-1';
/** Since #46835 a command that the installed CLI does not have is refused before any guard is asked, and `eln vm` is none today. The
 *  budget guard is what these tests look at, so the list of commands here has it. */
const guardianRights = () => ({ ...agentRightsFor('guardian')!,
  commands: () => ['vm', 'vm start'].map(path => ({ path: path.split(' '), aliases: [], options: [] }) as unknown as CommandTable[number]) });

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vm-budget-guard-'));
  temps.push(dir);
  return dir;
}

/** the scenarios below are written against the 3,000,000 KRW month — a copy of the shipped policy with only that number pinned (the
 *  shipped cap moves by CEO · 12-19 10:2x → 4,200,000 · asserted by name in budget-meter/vm-monthly-cap.test.ts) */
function pinned3m(root: string): string {
  const shipped = readFileSync(join(import.meta.dir, '../../../graphs/policies/vm-budget.yaml'), 'utf8');
  const out = join(root, 'vm-budget-3m.yaml');
  writeFileSync(out, shipped.replace(/^monthly_cap_krw: \d+/mu, 'monthly_cap_krw: 3000000'));
  return out;
}

function makeLivePortsWithStubExec(stateRoot: string, opts: { budgetPolicyPath?: string } = {}) {
  const execs: string[][] = [];
  const base = liveProfilePorts(stateRoot, { now: () => NOW, ...opts });
  const ports: ProfilePorts = {
    ...base,
    exec(argv) {
      execs.push([...argv]);
      return { rc: 0, out: `started ${argv.join(' ')}` };
    },
  };
  return { ports, execs };
}

describe('VM-BUDGET-MONTHLY-CAP · live coordinator budget-over guard', () => {
  test('parses explicit KRW/USD/TTL flags and host-catalog rates, fails closed on unknown VM', () => {
    expect(parseVmStartBudgetCommand('eln vm start burst-1 --hourly-krw 25000 --hours 2', catalog, 4)).toEqual({
      vm: 'burst-1',
      hourlyRateKrw: 25_000,
      plannedHours: 2,
    });
    expect(parseVmStartBudgetCommand(`eln vm start ${PAID_CATALOG_HOST.host} --ttl 3h`, catalog, 4)).toEqual({
      vm: PAID_CATALOG_HOST.host,
      hourlyRateUsd: PAID_CATALOG_HOST.ratePerHourUsd,
      plannedHours: 3,
    });
    expect(parseVmStartBudgetCommand('eln vm start burst-1 --planned-krw 50000', catalog, 4)).toEqual({
      vm: 'burst-1',
      hourlyRateKrw: 50_000,
      plannedHours: 1,
    });
    expect(parseVmStartBudgetCommand('eln vm start unknown-vm-99', catalog, 4)).toBeNull();
  });

  test('200만 + 5만 -> allowed (exec runs, 0 cards); >80% -> allowed + OP warn card; 290만 + 20만 -> denied + OP card', async () => {
    const root = makeRoot();
    const eff = guardianRights();
    const ctx = { agent: 'GUARDIAN', by: 'OP', why: 'test-vm-budget' };

    // Prior-month spend must not count toward December cap.
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 10, 29, 10, 0, 0)).toISOString(),
      vm: 'nov-vm',
      costKrw: 2_950_000,
    });
    // Current month: 2,000,000 KRW
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 1, 9, 0, 0)).toISOString(),
      vm: 'dec-vm-1',
      costKrw: 2_000_000,
    });

    // 1. 200만 + 5만 (25,000/h * 2h) = 205만 <= 300만 (68.3%) -> allowed, 0 cards
    const p1 = makeLivePortsWithStubExec(root, { budgetPolicyPath: pinned3m(root) });
    const r1 = await runProfileCommand(
      eff,
      { cmd: 'run', argv: ['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '25000', '--hours', '2'] },
      p1.ports,
      ctx,
    );
    expect(r1?.status).toBe('done');
    if (r1?.status === 'done') expect(r1.notices).toBeUndefined();
    expect(p1.execs).toEqual([['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '25000', '--hours', '2']]);

    // 2. +35만 -> 235만 + 15만 = 250만 (83.3% > 80%) -> allowed + OP warn card
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 2, 9, 0, 0)).toISOString(),
      vm: 'dec-vm-2',
      costKrw: 350_000,
    });
    const p2 = makeLivePortsWithStubExec(root, { budgetPolicyPath: pinned3m(root) });
    const r2 = await runProfileCommand(
      eff,
      { cmd: 'run', argv: ['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '50000', '--hours', '3'] },
      p2.ports,
      ctx,
    );
    expect(r2?.status).toBe('done');
    if (r2?.status === 'done') {
      expect(r2.notices).toHaveLength(1);
      expect(r2.notices?.[0]?.to).toBe('OP');
      expect(r2.notices?.[0]?.title).toContain('80%');
    }
    expect(p2.execs).toEqual([['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '50000', '--hours', '3']]);

    // 3. +55만 -> 290만 + 20만 = 310만 (>100%) -> denied (exec=0) + OP/CEO decision card
    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 3, 9, 0, 0)).toISOString(),
      vm: 'dec-vm-3',
      costKrw: 550_000,
    });
    const p3 = makeLivePortsWithStubExec(root, { budgetPolicyPath: pinned3m(root) });
    const r3 = await runProfileCommand(
      eff,
      { cmd: 'run', argv: ['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '50000', '--hours', '4'] },
      p3.ports,
      ctx,
    );
    expect(r3).toMatchObject({ status: 'denied', id: 'vm-start', to: 'OP' });
    if (r3?.status === 'denied') {
      expect(r3.why).toContain('3,100,000원');
      expect(r3.why).toContain('CEO');
    }
    expect(p3.execs).toEqual([]);
  });

  test('catalog host rate works end-to-end and unknown VM / broken policy fail closed', async () => {
    const root = makeRoot();
    const eff = guardianRights();
    const ctx = { agent: 'GUARDIAN', by: 'OP', why: 'test-catalog' };

    appendVmSpendRow(root, {
      at: new Date(Date.UTC(2026, 11, 4, 9, 0, 0)).toISOString(),
      vm: 'dec-vm-base',
      costKrw: 2_000_000,
    });

    const dir = join(root, 'res', 'graph-state');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'host-catalog.json'), JSON.stringify(catalog));
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const host = PAID_CATALOG_HOST.host;
    try {
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'world.jsonl');
      recordWorldEvents([{ event: 'world-actor', at: NOW.toISOString(), by: 'sim-guardian',
        actor: { id: 'vm:' + host, host, kind: 'vm', registered: true, owner: 'RES', mode: 'owner',
          meta: { roles: ['burst'], health: 'healthy' } } }], process.env.RESOURCE_FACTS_LEDGER);
      const pOk = makeLivePortsWithStubExec(root);
      const rOk = await runProfileCommand(eff, { cmd: 'run', argv: ['eln', 'vm', 'start', host, '--ttl', '3h'] }, pOk.ports, ctx);
      expect(rOk?.status).toBe('done');
      expect(pOk.execs).toHaveLength(1);
    } finally { if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous; }

    // Unknown host without rate -> fail-closed deny
    const pUnknown = makeLivePortsWithStubExec(root);
    const rUnknown = await runProfileCommand(eff, { cmd: 'run', argv: ['eln', 'vm', 'start', 'mystery-vm'] }, pUnknown.ports, ctx);
    expect(rUnknown).toMatchObject({ status: 'denied', id: 'vm-start', to: 'OP' });
    expect(pUnknown.execs).toEqual([]);

    // Broken policy YAML -> fail-closed deny
    const brokenPolicy = join(root, 'broken-vm-budget.yaml');
    writeFileSync(brokenPolicy, 'schema: wrong/0\n', 'utf8');
    const brokenVerdict = evaluateVmBudgetGuard(root, `eln vm start ${PAID_CATALOG_HOST.host} --ttl 3h`, { now: NOW, policyPath: brokenPolicy });
    expect(brokenVerdict.deny).toBe(true);
    expect(brokenVerdict.to).toBe('OP');
  });

  test('E4 Guardian voice: 200만+5만 runs with 0 cards · >80% runs and posts OP warn · 290만+20만 denies and posts OP card', async () => {
    const root = makeRoot();
    const memory = fileMemory(join(root, 'guardian-mem'), { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
    const view = { now: NOW, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null };
    const rights = guardianRights();

    const runVoice = async (argv: string[]) => {
      const cards: Array<{ to: string; kind: string; body: string }> = [];
      const { ports, execs } = makeLivePortsWithStubExec(root, { budgetPolicyPath: pinned3m(root) });
      const cmds = {
        reap: () => '',
        route: () => '',
        proposeHands: () => '',
        escalate: (to: 'OP', why: string) => {
          cards.push({ to, kind: 'request', body: why });
          return `msg:${cards.length}`;
        },
        notify: (to: string, body: string, kind: 'request' | 'info') => {
          cards.push({ to, kind, body });
          return `msg:${cards.length}`;
        },
        demote: () => '',
      };
      const res = await guardianVoiceTurn(
        { id: 101, from: 'OP', body: '예비 VM 기동 확인', at: NOW.toISOString(), channel: 'mail' },
        view,
        {
          memory,
          cmds,
          soulText: '수호자',
          goalText: '예산 안 VM 기동',
          budgetOk: true,
          profile: { rights, ports },
          llm: { async complete() { return { model: 'fake', text: JSON.stringify({ reply: '확인했다.', actions: [{ cmd: 'run', argv }] }) }; } },
        },
      );
      return { res, cards, execs };
    };

    // 200만 + 5만 -> allow, 0 cards
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 11, 1, 9, 0, 0)).toISOString(), vm: 'base', costKrw: 2_000_000 });
    const t1 = await runVoice(['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '25000', '--hours', '2']);
    expect(t1.execs).toHaveLength(1);
    expect(t1.cards).toEqual([]);

    // 245만 + 5만 -> allow + OP warning card
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 11, 2, 9, 0, 0)).toISOString(), vm: 'warn', costKrw: 450_000 });
    const t2 = await runVoice(['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '25000', '--hours', '2']);
    expect(t2.execs).toHaveLength(1);
    expect(t2.cards).toHaveLength(1);
    expect(t2.cards[0]).toMatchObject({ to: 'OP', kind: 'info' });
    expect(t2.cards[0]?.body).toContain('80%');

    // 290만 + 20만 -> deny (0 execs) + OP decision card
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 11, 3, 9, 0, 0)).toISOString(), vm: 'cap', costKrw: 450_000 });
    const t3 = await runVoice(['eln', 'vm', 'start', SYNTHETIC_VM, '--hourly-krw', '50000', '--hours', '4']);
    expect(t3.execs).toEqual([]);
    expect(t3.cards).toHaveLength(1);
    expect(t3.cards[0]).toMatchObject({ to: 'OP', kind: 'request' });
    expect(t3.cards[0]?.body).toContain('vm-start');
    expect(t3.cards[0]?.body).toContain('CEO');
  });

  test('a rented server in the resource ledger counts to the month; a ledger that cannot be read refuses the start', () => {
    const root = makeRoot(), path = resourceLedgerPath(root), policyPath = pinned3m(root);
    const ask = () => evaluateVmBudgetGuard(root, `eln vm start ${SYNTHETIC_VM} --hourly-krw 100000 --hours 2`, { now: NOW, policyPath });
    expect(ask().deny).toBe(false);
    const at = new Date(Date.UTC(2026, 11, 5)).toISOString(), resource = { type: 'host', host: 'rented', cpuSlots: 1 };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
      { event: 'alloc.reserve', at, id: 'a1', who: 'RES', purpose: 'work', consumer: 'manual', resource, amount: {}, ttlMs: 3_600_000 },
      { event: 'alloc.grant', at, id: 'a1', expiresAt: at, mode: 'allocated', reason: 'x', alerts: [], resource },
      { event: 'alloc.release', at, id: 'a1', usage: { usd: 2_100 } },   // 2,100 USD at 1,400 won = 2,940,000 won
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    expect(ask()).toMatchObject({ deny: true, to: 'OP' });
    rmSync(path);
    mkdirSync(path);
    expect(ask()).toMatchObject({ deny: true, to: 'OP' });
  });
});
