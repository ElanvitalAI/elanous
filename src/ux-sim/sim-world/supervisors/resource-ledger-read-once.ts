// RESOURCE-LEDGER-READ-ONCE — every reader of the resource ledger reads from where the last reading stopped.
// Exercises the shipped readers (readResourceLedger, readResourceLedgerShared, readResourceLedgerKinds) against
// synthetic ledger files inside ctx.universeRoot; no network, credentials, or product code changes.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readResourceLedgerKinds, resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import {
  readResourceLedger,
  readResourceLedgerShared,
  resetResourceLedgerCache,
  type ResourceLedgerEvent,
} from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE_POLICY = {
  minWorkers: 1,
  maxWorkers: 4,
  scaleDownCpuPercent: 70,
  scaleUpCpuPercent: 30,
  gateReserveWorkers: 1,
} as const;

const POLICY_KIND = 'train-worker-policy' as const;

function makePolicyLine(seq: number, maxWorkers: number): string {
  const at = new Date(Date.UTC(2026, 11, 24, 0, Math.floor(seq / 60), seq % 60)).toISOString();
  return JSON.stringify({ event: POLICY_KIND, at, policy: { ...BASE_POLICY, maxWorkers } });
}

function maxWorkersOf(events: readonly ResourceLedgerEvent[]): number[] {
  return events
    .filter((e): e is Extract<ResourceLedgerEvent, { event: 'train-worker-policy' }> => e.event === POLICY_KIND)
    .map(e => e.policy.maxWorkers);
}

interface ChildReaderResult {
  readonly plain: { count: number; tail: number[]; bytes: number; error: string | null };
  readonly shared: { count: number; tail: number[]; bytes: number; error: string | null };
  readonly kinds: { count: number; tail: number[]; bytes: number; error: string | null };
}

function runReadersInNewProcess(ledgerPath: string, repoRoot: string): ChildReaderResult {
  const rlMod = JSON.stringify(join(repoRoot, 'src/resource-ledger/resource-ledger.ts'));
  const krMod = JSON.stringify(join(repoRoot, 'src/resource-ledger/kind-reader.ts'));
  const target = JSON.stringify(ledgerPath);
  const script = `
import { mock } from 'bun:test';
import * as realFs from 'node:fs';
const origReadFileSync = realFs.readFileSync;
const origReadSync = realFs.readSync;
const ledgerPath = ${target};
let bytesRead = 0;
const trackedFds = new Set();
const origOpenSync = realFs.openSync;
const origCloseSync = realFs.closeSync;
mock.module('node:fs', () => ({
  ...realFs,
  openSync: (...args) => {
    const fd = origOpenSync(...args);
    if (String(args[0]) === ledgerPath) trackedFds.add(fd);
    return fd;
  },
  closeSync: (fd) => {
    trackedFds.delete(fd);
    return origCloseSync(fd);
  },
  readFileSync: (...args) => {
    const r = origReadFileSync(...args);
    if (String(args[0]) === ledgerPath) bytesRead += typeof r === 'string' ? Buffer.byteLength(r) : r.length;
    return r;
  },
  readSync: (fd, buf, offset, len, pos) => {
    const n = origReadSync(fd, buf, offset, len, pos);
    if (n > 0 && trackedFds.has(fd)) bytesRead += n;
    return n;
  },
}));
const rl = await import(${rlMod});
const kr = await import(${krMod});
const runOne = (fn) => {
  bytesRead = 0;
  try {
    const rows = fn();
    const maxes = rows.filter(e => e.event === 'train-worker-policy').map(e => e.policy.maxWorkers);
    return { count: rows.length, tail: maxes.slice(-3), bytes: bytesRead, error: null };
  } catch (err) {
    return { count: -1, tail: [], bytes: bytesRead, error: err instanceof Error ? err.message : String(err) };
  }
};
const out = {
  plain: runOne(() => rl.readResourceLedger(ledgerPath)),
  shared: runOne(() => rl.readResourceLedgerShared(ledgerPath)),
  kinds: runOne(() => kr.readResourceLedgerKinds(['train-worker-policy'], ledgerPath)),
};
process.stdout.write(JSON.stringify(out));
`;
  const res = spawnSync(process.execPath, ['-e', script], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (res.status !== 0) {
    throw new Error(`child reader process failed (status=${res.status}): ${res.stderr.slice(0, 400)}`);
  }
  return JSON.parse(res.stdout) as ChildReaderResult;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RESOURCE-LEDGER-READ-ONCE',
    title: 'The resource ledger is read from where the last reading stopped, by every reader',
    async run(ctx) {
      const workDir = join(ctx.universeRoot, `rl-read-once-s${ctx.seed}`);
      const repoRoot = join(import.meta.dir, '../../../..');
      const failures: string[] = [];
      let checks = 0;
      let passed = 0;
      const check = (ok: boolean, msg: string) => {
        checks += 1;
        if (ok) passed += 1;
        else failures.push(msg);
      };

      mkdirSync(workDir, { recursive: true });
      try {
        const seedSlot = ((Math.abs(ctx.seed) % 70) + 10); // always 2 digits (10..79)
        const seedOffset = seedSlot * 100; // always 4 digits (1000..7900), so +1..+99 stays 4 digits

        // -------------------------------------------------------------------
        // E1: The ledger is rewritten in place (same size) or shortened:
        //     the snapshot is refused and all is read again.
        // -------------------------------------------------------------------
        const e1Path = join(workDir, 'e1-events.jsonl');
        const initialA = `${makePolicyLine(0, seedOffset + 10)}\n${makePolicyLine(1, seedOffset + 20)}\n`;
        const rewriteSameSize = `${makePolicyLine(0, seedOffset + 50)}\n${makePolicyLine(1, seedOffset + 60)}\n`;
        const shortened = `${makePolicyLine(0, seedOffset + 70)}\n`;

        for (const [name, reader] of [
          ['plain', (p: string) => readResourceLedger(p)],
          ['shared', (p: string) => readResourceLedgerShared(p)],
          ['kinds', (p: string) => readResourceLedgerKinds([POLICY_KIND], p)],
        ] as const) {
          resetResourceLedgerCache();
          resetLedgerKindCache();
          writeFileSync(e1Path, initialA);
          const first = maxWorkersOf(reader(e1Path));
          check(
            JSON.stringify(first) === JSON.stringify([seedOffset + 10, seedOffset + 20]),
            `E1(${name}) initial read got ${JSON.stringify(first)}`,
          );

          // In-place rewrite with exact same byte length
          writeFileSync(e1Path, rewriteSameSize);
          const afterRewrite = maxWorkersOf(reader(e1Path));
          check(
            statSync(e1Path).size === Buffer.byteLength(initialA)
              && JSON.stringify(afterRewrite) === JSON.stringify([seedOffset + 50, seedOffset + 60]),
            `E1(${name}) in-place rewrite did not re-read: got ${JSON.stringify(afterRewrite)}`,
          );

          // Truncated / shortened
          writeFileSync(e1Path, shortened);
          const afterTruncate = maxWorkersOf(reader(e1Path));
          check(
            JSON.stringify(afterTruncate) === JSON.stringify([seedOffset + 70]),
            `E1(${name}) truncation did not re-read: got ${JSON.stringify(afterTruncate)}`,
          );
        }

        // -------------------------------------------------------------------
        // E2: A line is half written at the moment of reading:
        //     it is taken at the next reading, neither lost nor twice.
        // -------------------------------------------------------------------
        const e2Path = join(workDir, 'e2-events.jsonl');
        const e2Line1 = makePolicyLine(0, seedOffset + 1);
        const e2Line2 = makePolicyLine(1, seedOffset + 2);
        const splitAt = 24;

        for (const [name, reader, lineHint] of [
          ['plain', (p: string) => readResourceLedger(p), 'resource-ledger.ts:417'],
          ['shared', (p: string) => readResourceLedgerShared(p), 'resource-ledger.ts:321'],
          ['kinds', (p: string) => readResourceLedgerKinds([POLICY_KIND], p), 'kind-reader.ts:121'],
        ] as const) {
          resetResourceLedgerCache();
          resetLedgerKindCache();
          writeFileSync(e2Path, `${e2Line1}\n`);
          const r1 = maxWorkersOf(reader(e2Path));
          check(
            JSON.stringify(r1) === JSON.stringify([seedOffset + 1]),
            `E2(${name}) initial read got ${JSON.stringify(r1)}`,
          );

          appendFileSync(e2Path, e2Line2.slice(0, splitAt));
          try {
            const rPartial = maxWorkersOf(reader(e2Path));
            check(
              JSON.stringify(rPartial) === JSON.stringify([seedOffset + 1]),
              `E2(${name}) partial line leaked or dropped earlier row: ${JSON.stringify(rPartial)}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            check(false, `E2(${name}) ${lineHint} threw on half-written line: ${msg}`);
          }

          appendFileSync(e2Path, `${e2Line2.slice(splitAt)}\n`);
          try {
            const rComplete = maxWorkersOf(reader(e2Path));
            check(
              JSON.stringify(rComplete) === JSON.stringify([seedOffset + 1, seedOffset + 2]),
              `E2(${name}) completed line not taken once: ${JSON.stringify(rComplete)}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            check(false, `E2(${name}) threw after line completed: ${msg}`);
          }
        }

        // -------------------------------------------------------------------
        // C1 / U1: A new process gives the same state as a full reading and
        //          reads only the snapshot and the new lines.
        // -------------------------------------------------------------------
        const c1Path = join(workDir, 'c1-events.jsonl');
        const initialCount = 40;
        const initialLines = Array.from({ length: initialCount }, (_, i) => makePolicyLine(i, seedOffset + i + 1));
        writeFileSync(c1Path, `${initialLines.map(l => `${l}\n`).join('')}`);

        // Process 1: warm/seed any snapshot
        const p1 = runReadersInNewProcess(c1Path, repoRoot);
        check(p1.plain.count === initialCount, `C1(plain) warm process read ${p1.plain.count}/${initialCount}`);
        check(p1.shared.count === initialCount, `C1(shared) warm process read ${p1.shared.count}/${initialCount}`);
        check(p1.kinds.count === initialCount, `C1(kinds) warm process read ${p1.kinds.count}/${initialCount}`);

        // Append 2 new lines
        const appended = [
          makePolicyLine(initialCount, seedOffset + initialCount + 1),
          makePolicyLine(initialCount + 1, seedOffset + initialCount + 2),
        ];
        const appendedText = `${appended.map(l => `${l}\n`).join('')}`;
        appendFileSync(c1Path, appendedText);

        const totalBytes = statSync(c1Path).size;
        const appendedBytes = Buffer.byteLength(appendedText);
        // Allow up to appendedBytes + 1024 bytes for tail/header signature verification & snapshot metadata
        const maxAllowedBytes = appendedBytes + 1024;
        const expectedTail = [seedOffset + 40, seedOffset + 41, seedOffset + 42];

        // Process 2: new process must return full state (42 rows) while reading only snapshot + new lines
        const p2 = runReadersInNewProcess(c1Path, repoRoot);
        check(
          p2.shared.count === 42 && JSON.stringify(p2.shared.tail) === JSON.stringify(expectedTail) && p2.shared.bytes <= maxAllowedBytes,
          `C1(shared) resource-ledger.ts:267 read ${p2.shared.bytes}/${totalBytes} bytes (expected <= ${maxAllowedBytes})`,
        );
        check(
          p2.kinds.count === 42 && JSON.stringify(p2.kinds.tail) === JSON.stringify(expectedTail) && p2.kinds.bytes <= maxAllowedBytes,
          `C1(kinds) kind-reader.ts:20 read ${p2.kinds.bytes}/${totalBytes} bytes (expected <= ${maxAllowedBytes})`,
        );
        check(
          p2.plain.count === 42 && JSON.stringify(p2.plain.tail) === JSON.stringify(expectedTail) && p2.plain.bytes <= maxAllowedBytes,
          `C1(plain) resource-ledger.ts:278-281 read ${p2.plain.bytes}/${totalBytes} bytes (expected <= ${maxAllowedBytes})`,
        );

        ctx.recorder.event('ledger.read_once', {
          seed: ctx.seed,
          checks,
          passed,
          totalBytes,
          maxAllowedBytes,
          p2Bytes: { plain: p2.plain.bytes, shared: p2.shared.bytes, kinds: p2.kinds.bytes },
        });
        ctx.recorder.event('simkit.metric', { tasks: checks, completed: passed, hints: 0, calls: 2 });

        if (failures.length > 0) {
          return simWorldFailure(failures.join(' | '), failures.join(' | '));
        }
        return { ok: true };
      } finally {
        resetResourceLedgerCache();
        resetLedgerKindCache();
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];
