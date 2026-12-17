// LAND-DECIDE-SLOW-PR-FU (night shepherd 12-15 04:0x · #46504 r1) — the cross-tick ssh-down memory under concurrency and over a long
// reader: C1 two processes record different down hosts at once → both rows stay · C2 a long-lived reader asks a remembered host again
// once its window passed — a host an earlier tick remembered AND a host this reader itself failed on · E1 the memory unwritable → the
// reader fails open to the old behavior (one connect timeout per tick, never a stuck tick).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Receipt } from '../../../land-graph/land-graph.js';
import { createLedgerSshGrep, readFocused } from '../../../land-graph/receipt-evidence.js';
import { fileSshDownMemory, sshDownPath } from '../../../land-graph/ssh-down-memory.js';
import type { SimWorldScenario } from '../types.js';

const WINDOW_MS = 30 * 60_000; // 출처: land-checks-remote.yaml ssh_down_remember_min 30

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-SLOW-PR-FU',
  title: 'ssh-down memory: concurrent writers keep every row · a long reader retries past the window · an unwritable memory fails open',
  async run(ctx) {
    const root = ctx.universeRoot;
    const receipt = (base: string, host: string): Receipt => {
      const dir = join(base, 'receipts', host); mkdirSync(dir, { recursive: true });
      return { dir, head: 'e8c5beb644276a107b0586c60d639f6d87f1cd63', host, focused: ['src/x.test.ts'], rawDir: '/tmp/res-raw', focusedExit: 1 };
    };

    // C1 — two tick processes record different down hosts at the same moment
    const c1Root = join(root, 'c1');
    const mod = join(import.meta.dir, '../../../land-graph/ssh-down-memory.ts');
    const each = 40; // 출처: R-TST36 · 장면 리터럴 — failures per process (enough to interleave)
    const startAt = Date.now() + 1500; // 출처: R-TST36 · 장면 리터럴 — a shared start so both writers overlap
    const script = (tag: string) => `const { fileSshDownMemory } = await import(${JSON.stringify(mod)}); const m = fileSshDownMemory(${JSON.stringify(c1Root)}, ${WINDOW_MS}); while (Date.now() < ${startAt}) {} for (let i = 0; i < ${each}; i++) m.markDown('${tag}-' + i);`;
    const exits = await Promise.all(['a', 'b'].map((tag) => Bun.spawn([process.execPath, '-e', script(tag)], { stdout: 'ignore', stderr: 'ignore' }).exited));
    const c1Rows = (() => { try { return Object.keys(JSON.parse(readFileSync(sshDownPath(c1Root), 'utf8'))).length; } catch { return -1; } })();

    // C2 — one long-lived reader, the clock past the window
    let t = Date.parse('2026-12-14T17:53:00Z');
    const calls: string[] = [];
    const memory = fileSshDownMemory(join(root, 'c2'), WINDOW_MS, () => t);
    memory.markDown('spot-deleted'); // an earlier tick could not connect
    const reader = createLedgerSshGrep((host: string) => { calls.push(host); return { status: 255, stdout: '' }; }, () => null, memory);
    const count = (h: string) => calls.filter((c) => c === h).length;
    readFocused(receipt(root, 'spot-deleted'), reader);
    readFocused(receipt(root, 'flaky'), reader); // this reader's own connect failure
    readFocused(receipt(root, 'flaky'), reader);
    const inWindow = { remembered: count('spot-deleted'), own: count('flaky') };
    t += WINDOW_MS + 60_000; // 출처: R-TST36 · 장면 리터럴 — one minute past the window, the SAME reader
    readFocused(receipt(root, 'spot-deleted'), reader);
    readFocused(receipt(root, 'flaky'), reader);
    const pastWindow = { remembered: count('spot-deleted'), own: count('flaky') };

    // E1 — the memory cannot be written (its directory is a file) → the old per-process behavior
    const e1Root = join(root, 'e1'); mkdirSync(e1Root, { recursive: true });
    writeFileSync(join(e1Root, 'land-graph'), 'not a directory');
    const e1Calls: string[] = [];
    const e1Run = (host: string) => { e1Calls.push(host); return { status: 255, stdout: '' }; };
    const began = Date.now();
    const tick = () => { const g = createLedgerSshGrep(e1Run, () => null, fileSshDownMemory(e1Root, WINDOW_MS, () => t)); readFocused(receipt(root, 'gone'), g); readFocused(receipt(root, 'gone'), g); };
    tick(); tick();
    const e1 = { ssh: e1Calls.length, bounded: Date.now() - began < 10_000 }; // 출처: R-TST36 · 장면 리터럴 — never a stuck tick

    // Failure injection: persist diagnostic messages in the simulation's execution record, and verify restart/preservation.
    const failureRoot = join(root, 'failures');
    const failures = ['lock', 'write', 'rename'].map((stage) => {
      const stageRoot = join(failureRoot, stage);
      fileSshDownMemory(stageRoot, WINDOW_MS, () => t).markDown('prior');
      const before = readFileSync(sshDownPath(stageRoot), 'utf8');
      const logs: string[] = [];
      const failed = fileSshDownMemory(stageRoot, WINDOW_MS, () => t, {
        [stage]: () => { throw new Error(`injected ${stage}`); },
        warn: (message) => logs.push(message),
      });
      failed.markDown('new');
      const restarted = fileSshDownMemory(stageRoot, WINDOW_MS, () => t);
      return { stage, logs, preserved: readFileSync(sshDownPath(stageRoot), 'utf8') === before && !!restarted.downUntil('prior') && !restarted.downUntil('new') };
    });
    const badRoot = join(failureRoot, 'read');
    const badFile = sshDownPath(badRoot);
    mkdirSync(join(badRoot, 'land-graph'), { recursive: true }); writeFileSync(badFile, '{broken');
    const readLogs: string[] = [];
    const unreadable = fileSshDownMemory(badRoot, WINDOW_MS, () => t, { warn: (message) => readLogs.push(message) });
    const readMiss = unreadable.downUntil('prior') === null;
    unreadable.markDown('new');
    const readPreserved = readFileSync(badFile, 'utf8') === '{broken';
    ctx.recorder.event('simkit.metric', { failureDiagnostics: failures, readDiagnostics: readLogs, readPreserved });
    const failureChecks = failures.every(({ stage, logs, preserved }) => preserved && logs.some((message) => message.includes(`${stage} failed`) && message.includes(`injected ${stage}`))) && readMiss && readPreserved && readLogs.length === 2 && readLogs.every((message) => message.includes('read failed'));
    const observed = { c1: { exits, rows: c1Rows }, c2: { inWindow, pastWindow }, e1, failureChecks };
    const expected = { c1: { exits: [0, 0], rows: 2 * each }, c2: { inWindow: { remembered: 0, own: 1 }, pastWindow: { remembered: 1, own: 2 } }, e1: { ssh: 2, bounded: true }, failureChecks: true };
    ctx.recorder.event('simkit.metric', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
