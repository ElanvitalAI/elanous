import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48839', title: 'RUN-DOCTOR conflicting claim priorities',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const released: string[] = [], posted: string[] = [];
    const nudges: string[] = [], harvests: string[] = [];
    let phase = 0;
    const post = (_key: string, to: string) => { posted.push(to); return 1; };
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
      continueHand: async () => ({ ok: true, line: 'sent' }),
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => phase === 0 ? [
          { seat: 'HAND-TIED', address: 'tied', claims: [{ cell: 'keep', priority: 'P0' }, { cell: 'left', priority: 'P2' }, { cell: 'right', priority: 'P2' }] },
          { seat: 'HAND-UNIQUE', address: 'unique', claims: [{ cell: 'keep', priority: 'P0' }, { cell: 'lower', priority: 'P2' }] },
        ] : [
          { seat: 'HAND-FAIL', address: 'fail', frozen: true, ledger: { heldCells: ['fail'] } },
          { seat: 'HAND-OK', address: 'ok', frozen: true, ledger: { heldCells: ['ok'] } },
        ],
        recheck: async () => ({ ok: false, why: 'unused' }), approve: async () => ({ ok: false, line: 'unused' }),
        post, record: () => {},
        reap: () => ({ hub: root, mail: [], paths: v => { harvests.push(v.seat); return []; }, nudge: async v => { nudges.push(v.seat); if (v.seat === 'HAND-FAIL') throw Error('delivery failed'); }, close: async () => {}, release: (seat, cell) => released.push(`${seat}:${cell}`), post }),
      },
    };
    const body = createBody({ stateRoot: root, card }, deps);
    await withPolicies(card.policies, async () => body.observe({ now: new Date('2026-12-22T09:00:00Z'), card, state: memory.readState(), recall: null, level: 'live' }));
    phase = 1;
    await withPolicies(card.policies, async () => body.observe({ now: new Date('2026-12-22T09:10:00Z'), card, state: memory.readState(), recall: null, level: 'live' }));
    await withPolicies(card.policies, async () => body.observe({ now: new Date('2026-12-22T09:20:00Z'), card, state: memory.readState(), recall: null, level: 'live' }));
    // Force a two-tick screen census within one triage window.
    const partialRoot = mkdtempSync(join(ctx.universeRoot, 'partial-'));
    const partialCard = { ...card, policies: { ...card.policies, hand_stall_read_budget_sec: 0.01 } };
    const partialState = fileAgentMemory(partialRoot, card.id, card.supervisor).readState();
    const partialPosts: string[] = [];
    let elapsed = 0;
    const partialDeps: RunDoctorDeps = {
      ...deps, monotonicNow: () => elapsed,
      readHandScreen: async address => { elapsed += 10; return address === 'first' ? 'rate-limited' : 'path-mismatch'; },
      handStall: {
        ...deps.handStall!,
        views: async (_now, read) => {
          const screens = await read!(['first', 'second']);
          return ['first', 'second'].map(address => ({ seat: `HAND-${address.toUpperCase()}`, address, screen: screens.get(address) ?? undefined }));
        },
        reap: () => ({ hub: partialRoot, mail: [], paths: () => [], nudge: async () => {}, close: async () => {}, release: () => {}, post: (key, to) => { if (to === 'GUARDIAN') partialPosts.push(key); return 1; } }),
      },
    };
    const partialBody = createBody({ stateRoot: partialRoot, card: partialCard }, partialDeps);
    for (const at of ['2026-12-22T09:30:00Z', '2026-12-22T09:31:00Z']) {
      await withPolicies(partialCard.policies, async () => partialBody.observe({ now: new Date(at), card: partialCard, state: partialState, recall: null, level: 'live' }));
    }
    const spawnRoot = mkdtempSync(join(ctx.universeRoot, 'spawn-'));
    const hub = join(spawnRoot, 'hub'), checkout = join(spawnRoot, 'checkout');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: spawnRoot, stdio: 'ignore' });
    git('init', '-q', '--bare', hub); git('init', '-q', checkout);
    git('-C', checkout, 'config', 'user.name', 'Simulation'); git('-C', checkout, 'config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(checkout, 'work.txt'), 'work');
    git('-C', checkout, 'add', 'work.txt'); git('-C', checkout, 'commit', '-qm', 'work');
    let spawnCalls = 0, closes = 0, receipts = 0, active = true;
    const spawnDeps: RunDoctorDeps = { ...deps, handStall: {
      ...deps.handStall!,
      views: async () => active ? [{ seat: 'HAND-DEAD', address: 'dead', screen: 'session-dead', ledger: { heldCells: ['dead-cell'] } }] : [],
      reap: () => ({ hub, mail: [], paths: () => [checkout], nudge: async () => {}, close: async () => { closes++; active = false; }, release: () => {}, post: () => 1, spawn: async () => { if (++spawnCalls === 1) throw Error('spawn failed'); receipts++; } }),
    } };
    const spawnBody = createBody({ stateRoot: spawnRoot, card }, spawnDeps);
    const spawnState = fileAgentMemory(spawnRoot, card.id, card.supervisor).readState();
    for (const at of ['2026-12-22T10:00:00Z', '2026-12-22T10:10:00Z']) {
      await withPolicies(card.policies, async () => spawnBody.observe({ now: new Date(at), card, state: spawnState, recall: null, level: 'live' }));
    }
    const logPath = join(spawnRoot, 'loop-agents/run-doctor/hand-reap.jsonl');
    const episodes = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const last = episodes.at(-1);
    const failures: string[] = [];
    if (spawnCalls !== 2 || closes !== 1 || receipts !== 1 || !last?.reaped || !last?.ended) failures.push(`replacement: expected close=1 spawn=2 receipt=1 and completed episode, observed close=${closes} spawn=${spawnCalls} receipt=${receipts} ended=${Boolean(last?.ended)}`);
    if (partialPosts.length !== 2) failures.push(`census: expected 2 GUARDIAN handoffs after both screens, observed ${JSON.stringify(partialPosts)}`);
    if (nudges.filter(x => x === 'HAND-FAIL').length !== 2 || harvests.includes('HAND-FAIL')) failures.push(`probe: expected 2 failed delivery attempts and no harvest, observed attempts=${nudges.filter(x => x === 'HAND-FAIL').length} harvests=${JSON.stringify(harvests)}`);
    if (nudges.filter(x => x === 'HAND-OK').length !== 1) failures.push(`delivered: expected 1 successful probe, observed ${nudges.filter(x => x === 'HAND-OK').length}`);
    if (released.some(x => x.startsWith('HAND-TIED:')) || !posted.includes('DSP')) failures.push(`tied: expected no release and DSP handoff, observed releases=${JSON.stringify(released)} posts=${JSON.stringify(posted)}`);
    if (!released.includes('HAND-UNIQUE:lower')) failures.push(`unique: expected HAND-UNIQUE:lower release, observed ${JSON.stringify(released)}`);
    if (failures.length) return simWorldFailure(failures.join('\u2028'));
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
