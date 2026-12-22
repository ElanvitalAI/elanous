// Contract scenes only. This fixture allocator is NOT CoW and is NOT the production GC.
// C1 and whole-owner-crash recovery stay blocked until the workspace predecessors are wired.
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import type { VerifyTestWorkspacePort, VerifyTestRow } from '../../../kit/elan-organ/verify-test-workspace.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'pass' | 'crash' | 'flaky' | 'persistent-flaky' | 'cleanup' | 'missing';
const refuse = () => { throw Error('Unexpected legacy dispatch'); };
export async function verifyPortScene(mode: Mode) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-port-'));
  const rows: VerifyTestRow[] = [];
  let runs = 0;
  let releases = 0;
  const owned = new Set<string>();
  const req: LiveElanRequest = {
    organ: 'fixture-organ', lease: 'fixture-lease', role: 'verify', template: 'fixture-template',
    brain: { route: 'fixture', family: 'fixture', channel: 'native', model: 'fixture', declared: null, grade: null, skipped: [] },
    goal: 'Run the synthetic test', lane: null,
    units: [{ id: 'fixture-verify', goal: 'Run the synthetic test', verb: 'verify', base: 'a'.repeat(40), testArgv: [process.execPath, 'test', 'sample.test.ts'] }],
  };
  const port: VerifyTestWorkspacePort = {
    async acquire({ lease }) {
      const cwd = join(dir, 'tree');
      owned.add(cwd); // Stub of the predecessor's durable ownership record.
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'sample.test.ts'), "import { test, expect } from 'bun:test'; test('synthetic', () => expect(2 + 2).toBe(4));");
      return { id: lease, cwd, isolation: 'L2b' };
    },
    async run(lease, argv, signal) {
      runs++;
      writeFileSync(join(lease.cwd, 'test-output'), 'throwaway');
      const crash = mode === 'crash';
      const flaky = mode === 'persistent-flaky' || (mode === 'flaky' && runs === 1);
      const command = crash ? [process.execPath, '-e', "process.kill(process.pid, 'SIGKILL')"]
        : flaky ? [process.execPath, '-e', 'process.exit(1)'] : [...argv];
      const child = Bun.spawn(command, { cwd: lease.cwd, env: { ...process.env }, stdout: 'ignore', stderr: 'ignore' });
      const abort = () => child.kill();
      signal.addEventListener('abort', abort, { once: true });
      try {
        const exitCode = await child.exited;
        if (crash) throw Error('Synthetic test process died');
        return { exitCode, flaky };
      } finally { signal.removeEventListener('abort', abort); }
    },
    async release(lease) {
      releases++;
      if (mode === 'cleanup') return { remaining: 1 };
      rmSync(lease.cwd, { recursive: true });
      owned.delete(lease.cwd);
      return { remaining: 0 };
    },
    record: row => rows.push(row),
  };
  const ports: CaptainCodePorts = { code: refuse, source: refuse, room: refuse, localHost: 'fixture',
    remote: { leaseMs: 1, ready: refuse, run: refuse }, sleep: async () => {},
    verifyWorkspace: mode === 'missing' ? undefined : port };
  try {
    const handle = await captainCodeStart(refuse, ports)(req);
    if (mode === 'missing') return 'refused' in handle && handle.refused.includes('CAPSULE-WORKSPACE-GC')
      && readdirSync(dir).length === 0 ? { ok: true as const } : { ok: false as const, diff: 'Missing adapter did not refuse' };
    if ('refused' in handle) return { ok: false as const, diff: handle.refused };
    const result = await handle.done;
    const failed = ['crash', 'cleanup', 'persistent-flaky'].includes(mode);
    const retry = ['flaky', 'persistent-flaky'].includes(mode);
    if (result.verdict !== (failed ? 'failed' : 'done') || runs !== (retry ? 2 : 1) || releases !== 1
        || rows.filter(r => r.event === 'retry').length !== (retry ? 1 : 0))
      return { ok: false as const, diff: JSON.stringify({ result, runs, releases, rows }) };
    // A failed release must not claim clean success or forget the predecessor's ownership.
    const residue = mode === 'cleanup' ? 1 : 0;
    if (owned.size !== residue || readdirSync(dir).length !== residue
        || rows.filter(r => r.event === 'released').length !== (residue ? 0 : 1))
      return { ok: false as const, diff: 'Workspace ownership/release mismatch' };
    return { ok: true as const };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['VERIFY-L2B-PORT-PASS', 'pass'],
  ['VERIFY-L2B-PORT-TEST-CRASH', 'crash'],
  ['VERIFY-L2B-PORT-FLAKY', 'flaky'],
  ['VERIFY-L2B-PORT-PERSISTENT-FLAKY', 'persistent-flaky'],
  ['VERIFY-L2B-PORT-CLEANUP-FAILURE', 'cleanup'],
  ['VERIFY-L2B-PORT-MISSING', 'missing'],
].map(([id, mode]) => ({ id: id!, title: `L2b port contract: ${mode}; fixture allocator only`, run: () => verifyPortScene(mode as Mode) }));
