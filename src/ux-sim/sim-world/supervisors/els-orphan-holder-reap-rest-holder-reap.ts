// SIM-WORLD supervisors · ELS-ORPHAN-HOLDER-REAP-REST-HOLDER-REAP (parent ELS-ORPHAN-HOLDER-REAP C1 · P0):
// Injects a real-shaped holder table (`…els-holder… --state-root <tmp> --pane <p> …`) and the els journal's live panes:
//   4 orphan holders — PPID 1 · tmp test state root · pane absent from the journal · age ≥ 10m grace window
//   preserved       — production roots, a 12-minute journal-known pane, an unreadable journal, a live server, and a fresh
//                     tmp orphan inside its 10m grace window
// Verifies (seeds 1-5 · both engines): exactly the 4 orphan PIDs are SIGTERMed by exact PID + command re-verification,
// one audit row each (res/reaper/audit.jsonl), live holders untouched, the tick fact line, and two fail-closed inputs
// (unreadable journal · unreadable process table) reap nothing. Load-bearing guards are falsified in-scene: joining off
// plans the journal-known holder (the cell defect «B is skipped forever» flipped to its mirror «alive B is reaped»),
// and dropping the age guard plans the fresh orphan.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { elsJournalPath, saveJournal } from '../../../els/journal.js';
import { elsSocketPath } from '../../../els/protocol.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { holderReapOnce, planHolderReap, reaperAuditPath, type Proc, type ReapCandidate } from '../../../kit/reap/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

/** One injected holder process row in the real els-holder argv shape (src/els/holder.ts). */
const holder = (pid: number, stateRoot: string, pane: string, ageMin: number, ppid = 1): Proc => ({
  pid,
  ppid,
  pgid: pid,
  ageMs: ageMin * 60_000,
  cpu: 0,
  command: `${join(stateRoot, 'tree', 'bin', 'els-holder')} --state-root ${stateRoot} --pane ${pane} --cwd ${join(stateRoot, 'work')} --title t${pid}`,
});

async function runElsOrphanHolderReapRest(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-els-holder-reap-${ctx.engine}-s${ctx.seed}-`));
  let server: ReturnType<typeof createServer> | undefined;
  try {
    const tmpRootA = join(root, 'a');
    const tmpRootB = join(root, 'b');
    const badRoot = join(root, 'bad');
    const liveRoot = join(root, 'live');
    for (const dir of [tmpRootA, tmpRootB, badRoot, liveRoot]) mkdirSync(join(dir, 'els'), { recursive: true });
    const empty = { version: 1 as const, workspaces: [], tabs: [], panes: [] };
    saveJournal(elsJournalPath(tmpRootB), empty);
    saveJournal(elsJournalPath(liveRoot), empty);
    writeFileSync(elsJournalPath(badRoot), '{broken');
    saveJournal(elsJournalPath(tmpRootA), { version: 1, workspaces: [{ id: 'w', name: 'w', rootCwd: '/', purpose: '', host: '' }], tabs: [{ id: 't', workspaceId: 'w', label: '', focusPaneId: 'journaled-b' }], panes: [{ id: 'journaled-b', tabId: 't', kind: 'pty', title: '', cwd: '/', command: [], state: 'working', restore: 'none', ptyId: '', scrollback: '' }] });
    server = createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(elsSocketPath(liveRoot), resolve); });
    const prodRoot = '/Users/operator/.elanous';
    const orphans = [
      holder(4100 + ctx.seed, tmpRootA, 'orphan-a', 70), // etime 70m — below planReap's 2h line, above the 10m holder grace
      holder(4200 + ctx.seed, tmpRootB, 'orphan-b', 115),
      holder(4300 + ctx.seed, tmpRootA, 'orphan-c', 30),
      holder(4400 + ctx.seed, tmpRootB, 'orphan-d', 12),
    ];
    const preserved = [
      holder(4500 + ctx.seed, prodRoot, 'live-prod-1', 200),
      holder(4600 + ctx.seed, prodRoot, 'live-prod-2', 200),
      holder(4700 + ctx.seed, tmpRootA, 'journaled-b', 12),
      holder(4900 + ctx.seed, badRoot, 'unreadable', 12),
      holder(5000 + ctx.seed, liveRoot, 'live-server', 12), // tmp root but the els journal still owns the pane -> alive
    ];
    const fresh = holder(4800 + ctx.seed, tmpRootB, 'fresh-orphan', 5); // inside the 10m grace window -> waits
    const procs = [...orphans, ...preserved, fresh];
    const journalIds = new Set(['journaled-b', 'some-other-seat-pane']);

    // GREEN path: one planning pass kills exactly the four orphans, one audit row each, live holders untouched.
    const killed: number[] = [];
    const receipt = await holderReapOnce(
      { stateRoot: root, host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:30:00Z'), minAgeMs: 10 * 60_000, procs },
      { kill: (_host, cands: readonly ReapCandidate[]) => { killed.push(...cands.map(c => c.pid)); return { killed: [...killed], skipped: [] }; } },
    );
    const expected = orphans.map(o => o.pid).sort((a, b) => a - b);
    if (JSON.stringify(killed.sort((a, b) => a - b)) !== JSON.stringify(expected)) {
      return fail('killed-not-exactly-the-four-orphans', { killed, expected });
    }
    if (!receipt.unknownJournal || receipt.unknownProcs || receipt.planned.length !== 4) {
      return fail('receipt-shape-mismatch', receipt);
    }
    const auditText = (readFileSync(reaperAuditPath(root), 'utf8')).trim();
    const rows = auditText.split('\n').map(l => JSON.parse(l) as { pid: number; by: string; pane: string });
    if (rows.length !== 4 || new Set(rows.map(r => r.pid)).size !== 4 ||
        rows.some(r => r.by !== 'run-doctor holder-reap') ||
        JSON.stringify(rows.map(r => r.pid).sort((a, b) => a - b)) !== JSON.stringify(expected)) {
      return fail('audit-rows-not-four', rows);
    }
    if (rows.some(r => preserved.some(p => p.pid === r.pid) || r.pid === fresh.pid)) {
      return fail('preserved-holder-audited', rows);
    }

    // Load-bearing guard ① — the els-journal join: joining off would plan the journal-known holder (the defect mirror).
    const joinedOff = planHolderReap(procs, journalIds, Date.parse('2026-12-24T03:30:00Z'), { join: false, minAgeMs: 10 * 60_000 });
    if (!joinedOff.some(c => c.pane === 'journaled-b')) {
      return fail('join-guard-not-load-bearing', joinedOff.map(c => c.pane));
    }

    // Load-bearing guard ② — the grace window: dropping the age guard would plan the fresh orphan.
    const ageOff = planHolderReap(procs, journalIds, Date.parse('2026-12-24T03:30:00Z'), { minAgeMs: 0 });
    if (!ageOff.some(c => c.pane === 'fresh-orphan')) {
      return fail('age-guard-not-load-bearing', ageOff.map(c => c.pane));
    }

    // Production root is structurally out even with both guards off.
    const prodLeak = planHolderReap(procs, new Set(), Date.parse('2026-12-24T03:30:00Z'), { join: false, minAgeMs: 0 })
      .filter(c => preserved.slice(0, 2).some(p => p.pid === c.pid));
    if (prodLeak.length) return fail('production-holder-planned', prodLeak);

    // Tick lane: the body surfaces one fact line per receipt through the injected deps.holderReap.
    const card = loadCard('run-doctor');
    const mem = fileAgentMemory(join(root, 'tick'), card.id, card.supervisor);
    const ports: AgentPorts = { memory: mem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const deps: RunDoctorDeps = {
      redGates: () => [],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => [],
      inflight: () => false,
      diagnoses: () => [],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'none' }),
      recordRetry: () => {},
      holderReap: () => laneReceipt,
      blockHeal: () => null,
    };
    let laneReceipt = { ...receipt, unknownJournal: false };
    const body = createBody({ stateRoot: join(root, 'tick'), card }, deps);
    await tickAgent(card, body, ports, new Date(Date.parse('2026-12-24T03:31:00Z')));
    const obs = await withPolicies(card.policies, async () =>
      body.observe({ now: new Date(Date.parse('2026-12-24T03:32:00Z')), card, state: mem.readState(), recall: null, level: 'live' }));
    if (!obs.facts.some(f => f.includes('고아 holder 수거 계획 4건') && f.includes('SIGTERM 4'))) {
      return fail('tick-fact-line-missing', obs.facts);
    }

    // Fail-closed: unreadable journal (null) → no read, no reap, the unknown fact line.
    const fcKilled: number[] = [];
    const fcReceipt = await holderReapOnce(
      { stateRoot: join(root, 'fc'), host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:33:00Z'), minAgeMs: 10 * 60_000, procs: [preserved[3]!]  },
      { kill: (_host, cands) => { fcKilled.push(...cands.map(c => c.pid)); return { killed: fcKilled, skipped: [] }; } },
    );
    if (!fcReceipt.unknownJournal || fcReceipt.planned.length !== 0 || fcKilled.length !== 0) {
      return fail('unreadable-journal-not-fail-closed', fcReceipt);
    }
    const noProcs = await holderReapOnce(
      { stateRoot: join(root, 'fc'), host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:33:00Z'), minAgeMs: 10 * 60_000 },
      { ps: () => null, kill: () => { throw new Error('unreadable process table must not kill'); } },
    );
    if (!noProcs.unknownProcs || noProcs.planned.length) return fail('unreadable-process-table-not-fail-closed', noProcs);
    laneReceipt = fcReceipt;
    const obsFc = await withPolicies(card.policies, async () =>
      body.observe({ now: new Date(Date.parse('2026-12-24T03:34:00Z')), card, state: mem.readState(), recall: null, level: 'live' }));
    if (!obsFc.facts.some(f => f.includes('els 저널 읽기 실패'))) {
      return fail('fail-closed-fact-line-missing', obsFc.facts);
    }
    return { ok: true };
  } finally {
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-ORPHAN-HOLDER-REAP-REST-HOLDER-REAP',
    title: 'ELS orphan holder reap rest: exactly the four orphan holder PIDs SIGTERMed, live holders preserved, four audit rows, fail-closed on unreadable journal or process table (parent ELS-ORPHAN-HOLDER-REAP C1)',
    run: runElsOrphanHolderReapRest,
  },
];
