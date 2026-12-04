// CAPSULE-DOOR-ARGV (대표 12-02 17:0x P0) — the capsule doors' argv parsed by the REAL `eln` commander program.
//
// S: 12-01 22:01Z → 12-02 07:48Z every review-loop / judge-butler cell-E4 capsule died «error: unknown option '--remote'» (0 of
//    the last 200 receipts ok · review queue 78 · oldest 22 h · judge 34 h). capsule-executor.test.ts compared the built argv to a
//    literal copy of the same wrong argv — it passed for ten hours.
// C: an argv test that compares literals proves only that the code returns what the test author typed.
// A: build each door's argv with the product builder, then walk it through the real program the way commander dispatches
//    (parseOptions at each level · subcommand by name/alias) — the command path must be the one named here as a literal
//    (rule 11: the expectation is not made by the product) and the leaf must leave no unknown option.
import { describe, expect, test } from 'bun:test';
import type { Command } from 'commander';
import { program } from '../../index.js';
import { buildCapsuleDoorInvocation, type CapsuleDoorBuilderOpts, type CapsuleSupplyPlan } from './capsule-executor.js';
import type { LeasedCapsule, ScaleWorkItem } from './index.js';

/** Walk argv through `root` like commander's dispatch: parse this level's options, descend into a named subcommand, else stop.
 *  Returns the command path and the options nobody knew. */
function dispatch(root: Command, argv: readonly string[]): { path: string[]; unknownOptions: string[] } {
  let cmd = root; const path: string[] = []; let args = [...argv];
  for (;;) {
    const parsed = cmd.parseOptions(args);
    const next = parsed.operands[0];
    const sub = next === undefined ? undefined : cmd.commands.find(c => c.name() === next || c.aliases().includes(next));
    if (!sub) {
      const allowsUnknown = (cmd as unknown as { _allowUnknownOption?: boolean })._allowUnknownOption === true;
      return { path, unknownOptions: allowsUnknown ? ['(allowUnknownOption — the door must not rely on it)'] : parsed.unknown.filter(t => t.startsWith('-')) };
    }
    path.push(sub.name()); cmd = sub; args = [...parsed.operands.slice(1), ...parsed.unknown];
  }
}

const epochMs = Date.parse('2026-12-02T08:00:00.000Z');
const lease = (over: Partial<ScaleWorkItem> & Pick<ScaleWorkItem, 'kind'>, lane?: string): LeasedCapsule => {
  const item: ScaleWorkItem = { id: 'I-1', cell: 'CELL-A1', head: 'abcdef0123456789abcdef0123456789abcdef01', pr: 42001, enqueuedAtMs: epochMs, estDurationMs: 60_000, estCostUsd: 0.05, ...over };
  return { capsuleId: 'cap-1', workerId: 'scale:x:CELL-A1@abcdef012345', paneId: 'els-tab:cap-1', shardKey: 'CELL-A1@abcdef012345', generation: 1,
    host: 'sim-host-a', item, startedAtMs: epochMs, leaseExpiresAtMs: epochMs + 120_000, ...(lane ? { lane } : {}) };
};
const supplyPlan: CapsuleSupplyPlan = {
  lanes: [{ name: 'half-a', cap: 4, healthy: true }, { name: 'half-b', cap: 4, healthy: true }], // 출처: #41619 capsule-executor.test.ts supply plan fixture (per_reviewer_slots 4)
  specs: {
    'half-a': { lane: 'half-a', engine: 'api', model: 'sim-model-alpha' },
    'half-b': { lane: 'half-b', engine: 'acp', acpBackend: 'sim-acp', acpModel: 'sim-model-beta' },
  },
};

describe('capsule door argv — real eln commander program', () => {
  test('every eln door parses: known command path · zero unknown options', () => {
    const cases: Array<{ name: string; lease: LeasedCapsule; opts?: CapsuleDoorBuilderOpts; path: string[] }> = [
      { name: 'cell E4 (no PR)', lease: lease({ kind: 'e4-run', pr: undefined }), opts: { elanousBin: 'eln', releaseVersion: '0.4.4' }, path: ['release', 'checklist', 'evidence', 'run'] },
      { name: 'judge candidate (no PR)', lease: lease({ kind: 'judge-candidate', pr: undefined }), opts: { elanousBin: 'eln' }, path: ['release', 'checklist', 'evidence', 'run'] },
      { name: 'security review · api half', lease: lease({ kind: 'security-review', pr: 42101 }, 'half-a'), opts: { supplyPlan }, path: ['self', 'review'] },
      { name: 'security review · acp half', lease: lease({ kind: 'security-review', pr: 42102 }, 'half-b'), opts: { supplyPlan }, path: ['self', 'review'] },
      { name: 'generic long work', lease: lease({ kind: 'generic', pr: undefined }), path: ['mission', 'run'] },
    ];
    const bad: string[] = [];
    for (const c of cases) {
      const built = buildCapsuleDoorInvocation(c.lease, c.opts);
      if (!built.ok) { bad.push(`${c.name}: not built (${built.reason})`); continue; }
      const r = dispatch(program, built.invocation.args);
      if (r.path.join(' ') !== c.path.join(' ')) bad.push(`${c.name}: command path «${r.path.join(' ')}» ≠ «${c.path.join(' ')}» · argv ${built.invocation.args.join(' ')}`);
      if (r.unknownOptions.length) bad.push(`${c.name}: unknown option ${r.unknownOptions.join(' ')} · argv ${built.invocation.args.join(' ')}`);
    }
    expect(bad).toEqual([]);
  });

  test('the parser walk catches the 12-02 argv (a misplaced root flag is an unknown option)', () => {
    expect(dispatch(program, ['self', 'review', '42101', '--remote', 'sim-host-a', '--json']).unknownOptions).toContain('--remote');
    expect(dispatch(program, ['release', 'checklist', 'evidence', 'run', 'CELL-A1', '--remote', 'sim-host-a']).unknownOptions).toContain('--remote');
  });
});

describe('capsule door cwd (CAPSULE-DOOR-REPO-CWD · 12-02 19:37)', () => {
  test('the live runner runs the door in the cwd it is given, with its env on top of the process env', async () => {
    const { createLiveCapsuleDoorRunner } = await import('./capsule-executor.js');
    const { mkdtempSync, realpathSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = realpathSync(mkdtempSync(`${tmpdir()}/capsule-cwd-`));
    const runner = createLiveCapsuleDoorRunner({ cwd: dir, env: { CAPSULE_SIM_REPO: 'sim/repo' } });
    const out = await runner.run({ lease: lease({ kind: 'generic' }), invocation: { door: 'mission-hand', host: 'sim-host-a', workKind: 'generic', command: 'sh', args: ['-c', 'pwd; echo $CAPSULE_SIM_REPO'] }, signal: new AbortController().signal });
    expect(out.ok).toBe(true);
    expect(out.summary).toContain(dir);
    expect(out.summary).toContain('sim/repo');
  });
});
