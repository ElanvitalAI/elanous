// Real release executor and placement, with a fixture world ledger, virtual clock and fake process device.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { createRun, loadRun, markDone, releaseSteps, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'release-pregate');
  mkdirSync(root, { recursive: true });
  const saved = { RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER, RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY };
  const ledger = join(root, 'world.jsonl');
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  process.env.RESOURCE_FACTS_POLICY = join(root, 'missing-policy');
  try {
    const at = new Date().toISOString();
    const checks = ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'];
    for (const [host, load1] of [['fixture-a', 0], ['fixture-b', 4]] as const) {
      recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
        id: `host:${host}`, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
        meta: { tags: ['role:gate'], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1, memAvailGb: 64,
          diskFreeMb: 65536, factsAt: at, readiness: { at, verdict: 'ready', failed: [], passed: checks } },
      } }], ledger);
    }
    resetResourceFactsCache();
    const clock = { rehearsalAt: '2026-11-25T13:00:00.000Z', cutAt: '2026-11-25T19:00:00.000Z', publishAt: '2026-11-25T21:00:00.000Z' };
    const version = '0.3.36';
    const opts = { railHqHost: null, seatState: join(root, 'seats'), uid: 501, cli: 'elanous', repo: root, instanceRoot: root };
    let now = new Date('2026-11-25T19:00:00.000Z');
    const messages: string[] = [];
    const attempts: string[] = [];
    const selected = releaseSteps(version, clock, { notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, opts).find(s => s.id === 'pregate')?.host;
    createRun(root, { version, quick: true, clock, profile: 'normal' }, now, opts);
    markDone(root, version, 'cut', 'REL', 'fixture', now, opts);
    markDone(root, version, 'cut-push', 'REL', 'fixture', now, opts);
    const deps: ExecDeps = {
      stateRoot: root, now: () => now, mode: () => 'live',
      probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => null, readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [version], installedVersion: async () => null },
      detect: async () => null,
      start: (step, _cmd, logPath, rcPath) => {
        if (step.id === 'pregate') {
          attempts.push(step.host);
          writeFileSync(logPath, attempts.length === 1 ? "argument --host: invalid choice: 'fixture-a' (choose from 'fixture-c', 'fixture-b')\n" : 'started\n');
          writeFileSync(rcPath, attempts.length === 1 ? '2' : '0');
        } else { writeFileSync(logPath, 'ok'); writeFileSync(rcPath, '0'); }
        return 1234;
      },
      alive: () => false, post: (_to, _kind, body) => { messages.push(body); return 'fixture'; }, planOptions: opts,
    };
    for (let i = 0; i < 5; i++) { await tickRelease(version, deps); now = new Date(now.getTime() + 60_000); }
    const status = loadRun(root, version)?.steps.pregate?.status;

    const failedRoot = join(ctx.universeRoot, 'release-pregate-failed');
    mkdirSync(failedRoot, { recursive: true });
    createRun(failedRoot, { version, quick: true, clock, profile: 'normal' }, now, opts);
    markDone(failedRoot, version, 'cut', 'REL', 'fixture', now, opts);
    markDone(failedRoot, version, 'cut-push', 'REL', 'fixture', now, opts);
    const failureMessages: string[] = [];
    const failedDeps: ExecDeps = { ...deps, stateRoot: failedRoot,
      start: (step, _cmd, logPath, rcPath) => { writeFileSync(logPath, 'refused'); writeFileSync(rcPath, step.id === 'pregate' ? '2' : '0'); return 1234; },
      post: (to, _kind, body) => { if (to === 'OP') failureMessages.push(body); return 'fixture'; },
    };
    await tickRelease(version, failedDeps); now = new Date(now.getTime() + 60_000); await tickRelease(version, failedDeps);
    const exceptionRoot = join(ctx.universeRoot, 'release-pregate-exception');
    mkdirSync(exceptionRoot, { recursive: true });
    createRun(exceptionRoot, { version, quick: true, clock, profile: 'normal' }, now, opts);
    markDone(exceptionRoot, version, 'cut', 'REL', 'fixture', now, opts);
    markDone(exceptionRoot, version, 'cut-push', 'REL', 'fixture', now, opts);
    const exceptionMessages: string[] = [];
    const exceptionDeps: ExecDeps = { ...deps, stateRoot: exceptionRoot,
      start: (step, ...args) => { if (step.id === 'pregate') throw new Error('fixture unavailable'); return deps.start(step, ...args); },
      post: (_to, _kind, body) => { exceptionMessages.push(body); return 'fixture'; },
    };
    await tickRelease(version, exceptionDeps);
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing-ledger');
    resetResourceFactsCache();
    const unknown = releaseSteps(version, clock, { notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, opts).find(s => s.id === 'pregate');
    const unknownRoot = join(ctx.universeRoot, 'release-pregate-unknown');
    mkdirSync(unknownRoot, { recursive: true });
    createRun(unknownRoot, { version, quick: true, clock, profile: 'normal' }, now, opts);
    markDone(unknownRoot, version, 'cut', 'REL', 'fixture', now, opts);
    markDone(unknownRoot, version, 'cut-push', 'REL', 'fixture', now, opts);
    const unknownMessages: string[] = [];
    const unknownAttempts: string[] = [];
    const unknownDeps: ExecDeps = { ...deps, stateRoot: unknownRoot,
      start: (step, _cmd, logPath, rcPath) => {
        if (step.id === 'pregate') unknownAttempts.push(step.host);
        writeFileSync(logPath, 'no eligible host'); writeFileSync(rcPath, step.id === 'pregate' ? '1' : '0'); return 1234;
      },
      post: (to, _kind, body) => { if (to === 'OP') unknownMessages.push(body); return 'fixture'; },
    };
    await tickRelease(version, unknownDeps); now = new Date(now.getTime() + 60_000); await tickRelease(version, unknownDeps);
    // Both profiles must tell OP when the command could not begin, including an empty host roster.
    const quickCards: boolean[] = [];
    for (const missingHost of [false, true]) {
      const quickRoot = join(ctx.universeRoot, `release-pregate-quick-${missingHost}`);
      mkdirSync(quickRoot, { recursive: true });
      const quickOpts = { ...opts, pregateHosts: missingHost ? [] : ['fixture-a'] };
      createRun(quickRoot, { version, quick: true, clock, profile: 'quick-surgery' }, now, quickOpts);
      markDone(quickRoot, version, 'cut', 'REL', 'fixture', now, quickOpts);
      markDone(quickRoot, version, 'cut-push', 'REL', 'fixture', now, quickOpts);
      const cards: string[] = [];
      const quickDeps: ExecDeps = { ...deps, stateRoot: quickRoot, planOptions: quickOpts,
        start: (step, _cmd, logPath, rcPath) => {
          writeFileSync(logPath, 'refused');
          writeFileSync(rcPath, step.id === 'pregate' ? (missingHost ? '1' : '2') : '0');
          return 1234;
        },
        post: (to, _kind, body) => { if (to === 'OP') cards.push(body); return 'fixture'; },
      };
      await tickRelease(version, quickDeps); now = new Date(now.getTime() + 60_000); await tickRelease(version, quickDeps);
      quickCards.push(cards.some(body => body.includes('Pregate not run: could not start')));
    }
    const seen = { quickCards, selected, attempts, status, notified: failureMessages.some(s => s.includes('Pregate not run: could not start')), failedStatus: loadRun(failedRoot, version)?.steps.pregate?.status, exceptionNotified: exceptionMessages.some(s => s.includes('Pregate not run: could not start')), unknownHost: unknown?.host, unknownFails: unknown?.cmd?.includes('exit 1'), unknownAttempts, unknownStatus: loadRun(unknownRoot, version)?.steps.pregate?.status, unknownCard: unknownMessages.some(s => s.includes('Pregate not run: could not start') && s.includes('exit 1')) };
    const expected = { quickCards: [true, true], selected: 'fixture-a', attempts: ['fixture-a', 'fixture-b'], status: 'done', notified: true, failedStatus: 'failed', exceptionNotified: true, unknownHost: 'none', unknownFails: true, unknownAttempts: ['none'], unknownStatus: 'failed', unknownCard: true };
    ctx.recorder.event('pregate.placement-and-retry', seen);
    return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'pregate evidence mismatch', diff: JSON.stringify({ seen, expected }) };
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetResourceFactsCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RELEASE-PREGATE-HOST-SAME-LIST', title: 'Pregate host placement, retry and start failure', run },
  { id: 'GOAL-LAND-REPAIR-51534-PROOF', title: 'Release pregate repair proof', run },
];
