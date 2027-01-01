import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { rowFor, sweepHostSync } from '../../../kit/host-readiness/live.js';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-20T12:00:00.000Z');
const host = (name: string, factsAt?: string): HostFact => ({ host: name, roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', state: 'active', ...(factsAt && { factsAt }) });
const policy = loadReadinessPolicy();
const stdout = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok', 'pty_spawn=ok', `disk_free_kb=${200 * 1048576}`, `root_free_kb=${300 * 1048576}`, `mem_total_kb=${32 * 1048576}`, `epoch=${now.getTime() / 1000}`, `head_epoch=${now.getTime() / 1000}`].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48566', title: 'Guardian holds stale readiness, observes other writers and stops at its shared budget',
  async run(ctx) {
    const problems: string[] = [];
    for (const part of ['C1', 'E1', 'U1'] as const) {
    try {
    const old = { verdict: 'not-ready' as const, at: '2026-12-20T11:00:00.000Z', failed: ['repo_fresh'] };
    const h = { ...host('minim5'), readiness: old };
    const result = sweepHostSync({ policy, done: null, now: () => now, tipEpoch: null }, h, () => ({ status: 0, stdout, stderr: '', startMs: now.getTime(), endMs: now.getTime() }));
    const row = rowFor(result, h, policy, true);
    if (row?.verdict !== 'not-ready' || !row.failed.includes('repo_fresh')) problems.push(`${part} readiness: expected previous repo_fresh block, observed ${row?.verdict} ${row?.failed.join(',')}`);

    const fresh = sweepHostSync({ policy, done: null, now: () => now, tipEpoch: now.getTime() / 1000 }, h, () => ({ status: 0, stdout, stderr: '', startMs: now.getTime(), endMs: now.getTime() }));
    const freshRow = rowFor(fresh, h, policy, true);
    if (freshRow?.verdict !== 'ready') problems.push(`${part} fresh: expected ready after a fresh measurement, observed ${freshRow?.verdict} ${freshRow?.failed.join(',')}`);

    const root = join(ctx.universeRoot, `facts-${part}`);
    const dir = join(root, 'loop-agents', 'guardian'); mkdirSync(dir, { recursive: true });
    const file = join(dir, 'facts-freshness.json');
    writeFileSync(file, JSON.stringify({ started: '2026-12-20T10:00:00.000Z', lastWrite: '2026-12-20T11:00:00.000Z' }));
    const cards: string[] = [];
    const ports = { hosts: [host('writer', '2026-12-20T11:59:00.000Z')], checkHq: () => null, poolSize: () => 1, publish: () => {}, card: (_key: string, body: string) => { cards.push(body); return 1; } };
    runHostAvailabilityPulse([], now, root, ports, join(root, 'ledger.jsonl'));
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (cards.length !== 0 || state.lastWrite !== '2026-12-20T11:59:00.000Z') problems.push(`${part} latest-write: expected no card and 2026-12-20T11:59:00.000Z, observed ${cards.length} cards and ${state.lastWrite}`);
    writeFileSync(file, JSON.stringify({ started: '2026-12-20T10:00:00.000Z', lastWrite: '2026-12-20T11:59:30.000Z' }));
    runHostAvailabilityPulse([], now, root, ports, join(root, 'ledger.jsonl'));
    const normalWrite = JSON.parse(readFileSync(file, 'utf8')).lastWrite;
    if (normalWrite !== '2026-12-20T11:59:30.000Z' || cards.length !== 0) problems.push(`${part} previous-write: expected 11:59:30 and no card, observed ${normalWrite} and ${cards.length} cards`);

    const budgetRoot = join(ctx.universeRoot, `budget-${part}`);
    let clock = 1_000_000; let calls = 0; const originalNow = Date.now;
    try {
      Date.now = () => clock;
      const ssh = (() => { calls++; clock += 20_000; return { status: 255, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), pid: 0, output: [], signal: null }; }) as any;
      runHostAvailabilityPulse([], now, budgetRoot, { hosts: [host('stale-one'), host('stale-two'), host('stale-three')], probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 0, publish: () => {}, card: () => 1 }, join(budgetRoot, 'ledger.jsonl'));
    } finally { Date.now = originalNow; }
    if (calls !== 1) problems.push(`${part} budget: expected 1 ssh after budget consumed, observed ${calls}`);
    let normalCalls = 0;
    const fastSsh = (() => { normalCalls++; return { status: 255, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), pid: 0, output: [], signal: null }; }) as any;
    const normalRoot = join(ctx.universeRoot, `normal-budget-${part}`);
    runHostAvailabilityPulse([], now, normalRoot, { hosts: [host('fast-one'), host('fast-two')], probeDeps: { ssh: fastSsh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 0, publish: () => {}, card: () => 1 }, join(normalRoot, 'ledger.jsonl'));
    if (normalCalls !== 2) problems.push(`${part} budget-available: expected 2 ssh probes, observed ${normalCalls}`);

    const oldCheckout = stdout.replace(`head_epoch=${now.getTime() / 1000}`, `head_epoch=${Date.parse('2026-11-10T00:00:00Z') / 1000}`);
    const staleRepo = sweepHostSync({ policy, done: null, now: () => now, tipEpoch: now.getTime() / 1000 }, h, () => ({ status: 0, stdout: oldCheckout, stderr: '', startMs: now.getTime(), endMs: now.getTime() }));
    if (!staleRepo.failed.includes('repo_fresh')) problems.push(`${part} minim5: expected November 10 checkout to fail repo_fresh, observed ${staleRepo.failed.join(',') || 'no failures'}`);

    const scanRoot = join(ctx.universeRoot, `stale-${part}`), observed: string[] = [], asked: string[] = [], stallCards: string[] = [];
    const fakeSsh = ((_cmd: string, argv: string[]) => { asked.push(argv[4] ?? ''); return { status: 0, stdout: Buffer.from('8\n1\n1000000\n20000000\n'), stderr: Buffer.alloc(0), pid: 0, output: [], signal: null }; }) as any;
    const staleHosts = [host('mshq', '2026-12-14T12:00:00.000Z'), host('aws2')];
    runHostAvailabilityPulse([], now, scanRoot, { hosts: staleHosts, probeDeps: { ssh: fakeSsh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 2, publish: (event, data) => { if (event === 'facts-stale') observed.push(String(data.host)); }, card: (key) => { stallCards.push(key); return 1; } }, join(scanRoot, 'ledger.jsonl'));
    if (observed.sort().join(',') !== 'aws2,mshq' || asked.length !== 2) problems.push(`${part} stale facts: expected mshq and aws2 marked stale and 2 probes, observed marked=${observed.join(',')} probes=${asked.length}`);

    const stallRoot = join(ctx.universeRoot, `stall-${part}`), stallDir = join(stallRoot, 'loop-agents', 'guardian'); mkdirSync(stallDir, { recursive: true });
    writeFileSync(join(stallDir, 'facts-freshness.json'), JSON.stringify({ started: '2026-12-20T10:30:00.000Z', lastWrite: '2026-12-20T10:30:00.000Z' }));
    const pulseCards: string[] = [];
    const stalledPorts = { hosts: [host('silent', '2026-12-20T10:30:00.000Z')], checkHq: () => null, poolSize: () => 0, publish: () => {}, card: (key: string) => { if (key.startsWith('guardian-facts-stall:')) pulseCards.push(key); return 1; } };
    const dark = [{ host: 'silent', reachable: false, load1: null, ncpu: null }];
    runHostAvailabilityPulse(dark, now, stallRoot, stalledPorts, join(stallRoot, 'ledger.jsonl'));
    runHostAvailabilityPulse(dark, now, stallRoot, stalledPorts, join(stallRoot, 'ledger.jsonl'));
    if (pulseCards.length !== 1) problems.push(`${part} stalled pulse: expected exactly 1 card after 90 minutes over two ticks, observed ${pulseCards.length}`);
    } catch (error) { problems.push(`${part}: expected completed real tick, observed ${String(error)}`); }
    }
    return problems.length ? { ok: false, diff: problems.join('\u2028') } : { ok: true };
  },
}];
