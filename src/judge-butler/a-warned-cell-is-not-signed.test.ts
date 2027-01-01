import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerButlerCommands } from './butler-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, judgeCellInput, judgeHistoryMarks, listChecklist, setItem, setItemIfSnapshot } from '../release-loop/checklist.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/A-WARNED-CELL-IS-NOT-SIGNED.js';
import { judgeCell, type PrFacts } from './done-when.js';

const temps: string[] = [];
const prevConfigDir = getElanousConfigDirOverride();

afterEach(() => {
  if (prevConfigDir === undefined) resetElanousConfigDir();
  else setElanousConfigDir(prevConfigDir);
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('A-WARNED-CELL-IS-NOT-SIGNED', () => {
  test('reserved command reads the runtime policy and reports a missing policy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'reserved-runtime-'));
    temps.push(root);
    const policyDir = join(root, 'graphs', 'policies');
    mkdirSync(policyDir, { recursive: true });
    writeFileSync(join(policyDir, 'judging.yaml'), 'restrictions:\n  - id: runtime-only\n    issuer: OP\n    reason: runtime policy\n    scope: cell:CELL-A\n    expires: 2099-01-01T00:00:00Z\n');
    const previousRoot = process.env.ELANOUS_RUNTIME_ROOT;
    const previousExit = process.exitCode;
    const log = console.log;
    const error = console.error;
    const output: string[] = [];
    const errors: string[] = [];
    try {
      process.env.ELANOUS_RUNTIME_ROOT = root;
      setElanousConfigDir(join(root, 'state'));
      console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
      console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
      const run = async () => { const loop = new Command(); registerButlerCommands(loop); await loop.parseAsync(['butler', 'reserved', '--json'], { from: 'user' }); };
      await run();
      expect(JSON.parse(output[0]!).map((row: { id: string }) => row.id)).toEqual(['runtime-only']);
      process.env.ELANOUS_RUNTIME_ROOT = join(root, 'missing');
      await run();
      expect(errors[0]).toContain('butler reserved:');
      expect(process.exitCode).toBe(1);
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previousRoot;
      process.exitCode = previousExit ?? 0;
      console.log = log;
      console.error = error;
    }
  });
  test('supervisors/A-WARNED-CELL-IS-NOT-SIGNED pack, expect, and scenario pass', async () => {
    const pack = parse(readFileSync('src/ux-sim/worlds/packs/supervisors/A-WARNED-CELL-IS-NOT-SIGNED.yaml', 'utf8')) as {
      scenarios: Array<{ id: string; module: string }>;
    };
    const exp = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/A-WARNED-CELL-IS-NOT-SIGNED.json', 'utf8')) as {
      entries: Record<string, { expect: string }>;
    };
    expect(pack.scenarios[0]?.id).toBe('A-WARNED-CELL-IS-NOT-SIGNED');
    expect(exp.entries['supervisors/A-WARNED-CELL-IS-NOT-SIGNED']?.expect).toBe('green');
    const res = await simWorldScenarios[0]!.run({} as never);
    expect(res.ok).toBe(true);
  });

  test('E4: taken-back green persists across version move in board history; C1: another cell OP entry ends nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'warned-board-'));
    temps.push(root);
    mkdirSync(root, { recursive: true });
    setElanousConfigDir(root);

    const v1 = '0.4.10';
    const v2 = '0.4.11';
    const proof = { kind: 'sim' as const, ref: 'supervisors/A-WARNED-CELL-IS-NOT-SIGNED', status: 'exists' as const };
    // Two cells may not share one edge, and the name of the cell does not make it another one.
    const edgeOf: Record<string, string> = { 'DIRECTIVE-BREACH-OP-5F72FD7C': 'A breach taken back moves to the next version', 'CELL-WARNED': 'A warning stays while nobody reads it', 'CELL-OTHER': 'A reading of this cell says nothing about another' };
    const contractFor = (goal: string) => ({
      contract: 'goal-contract@1' as const,
      goal,
      sim: { device: 'supervisors' as const, status: 'exists' as const },
      core: [{ id: 'C1', claim: edgeOf[goal]!, security4: 'none' as const, proof }],
      edges: [{ id: 'E1', case: edgeOf[goal]!, expect: 'pinned' as const, proof }],
      universe: [{ id: 'U1', universe: 'test' as const, event: `Made-up board rows: ${edgeOf[goal]}`, proof }],
    });
    const doneProof = { universe: 'test' as const, command: 'bun test src/judge-butler/a-warned-cell-is-not-signed.test.ts' };
    const contract = contractFor('DIRECTIVE-BREACH-OP-5F72FD7C');
    addItem(v1, { id: 'DIRECTIVE-BREACH-OP-5F72FD7C', title: 'Taken back cell', origin: { by: 'hand' }, owner: 'OP', doneCriterion: 'Take-back holds until a proof after it', doneProof, contract });
    setItemIfSnapshot(v1, 'DIRECTIVE-BREACH-OP-5F72FD7C', { status: 'green' }, 'JUDGE-BUTLER', { title: 'Taken back cell', status: 'yellow', doneCriterion: 'Take-back holds until a proof after it', doneProof, contract }, { decidedBy: 'JUDGE-BUTLER', supervisedBy: 'OP' });
    setItem(v1, 'DIRECTIVE-BREACH-OP-5F72FD7C', { status: 'yellow', evidence: '#80001', reason: 'promise broken in operation' }, 'OP');

    // Move cell to another version v2.
    addItem(v2, { id: 'DIRECTIVE-BREACH-OP-5F72FD7C', title: 'Taken back cell', origin: { by: 'hand' }, owner: 'OP', doneCriterion: 'Take-back holds until a proof after it', doneProof, contract: contractFor('DIRECTIVE-BREACH-OP-5F72FD7C') }, { allowDuplicateId: true });
    setItem(v2, 'DIRECTIVE-BREACH-OP-5F72FD7C', { evidence: '#80001' }, 'OP');
    const marks = judgeHistoryMarks(['DIRECTIVE-BREACH-OP-5F72FD7C'], root);
    const v2Item = listChecklist(v2).items.find(i => i.id === 'DIRECTIVE-BREACH-OP-5F72FD7C')!;
    const cellIn: Parameters<typeof judgeCell>[0] = judgeCellInput(v2Item, undefined, marks.get(v2Item.id));
    expect(cellIn.takenBack?.by).toBe('OP');
    expect(cellIn.takenBack?.reason).toBe('promise broken in operation');

    const head = (80001).toString(16).padEnd(40, 'a');
    const facts = new Map<number, PrFacts>([[80001, {
      pr: 80001, merged: true, landedHead: head, files: ['src/judge-butler/done-when.ts'], securityFindings: [],
      binding: { declared: ['DIRECTIVE-BREACH-OP-5F72FD7C'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'd', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
    }]]);
    const verdict = judgeCell(cellIn, facts);
    expect(verdict.kind).toBe('missing');
    expect(verdict.why).toContain('promise broken in operation');

    // C1: another cell's OP evidence entry does not clear CELL-WARNED.
    const warnTs = new Date(Date.now() - 5_000).toISOString();
    addItem(v2, { id: 'CELL-WARNED', title: 'Warned', origin: { by: 'hand' }, owner: 'OP', doneCriterion: 'Warned cell waits', doneProof, contract: contractFor('CELL-WARNED') });
    addItem(v2, { id: 'CELL-OTHER', title: 'Other', origin: { by: 'hand' }, owner: 'OP', doneCriterion: 'Other cell', doneProof, contract: contractFor('CELL-OTHER') });
    // A new row starts without evidence: the warning is written by its own entry, as in operation.
    setItem(v2, 'CELL-WARNED', { evidence: `#80002\n[fault-gone-reading] ${warnTs} · a person reads it (payment)` }, 'gone-faults');
    setItem(v2, 'CELL-OTHER', { evidence: 'initial\nOP read CELL-OTHER' }, 'OP');
    const marks2 = judgeHistoryMarks(['CELL-WARNED', 'CELL-OTHER'], root);
    const warnedItem = listChecklist(v2).items.find(i => i.id === 'CELL-WARNED')!;
    const warnedIn: Parameters<typeof judgeCell>[0] = judgeCellInput(warnedItem, undefined, marks2.get('CELL-WARNED'));
    expect(warnedIn.opReading).toBeUndefined();
    facts.set(80002, {
      pr: 80002, merged: true, landedHead: head, files: ['src/judge-butler/done-when.ts'], securityFindings: [],
      binding: { declared: ['CELL-WARNED'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'd', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
    });
    expect(judgeCell(warnedIn, facts).why).toContain('a person reads it');

    // A note that OP writes for another purpose is no reading; the reading of `eln butler read` is one. A hand cannot write it.
    const after = (line: string, by: string): string => {
      const evidence = listChecklist(v2).items.find(i => i.id === 'CELL-WARNED')!.evidence!;
      setItem(v2, 'CELL-WARNED', { evidence: `${evidence}\n${line}` }, by);
      return judgeCell(judgeCellInput(listChecklist(v2).items.find(i => i.id === 'CELL-WARNED')!, undefined, judgeHistoryMarks(['CELL-WARNED'], root).get('CELL-WARNED')), facts).why;
    };
    expect(after('goal launched by OP', 'OP')).toContain('a person reads it');
    expect(after(`[op-reading] ${new Date().toISOString()} · OP · looks fine`, 'HAND')).toContain('a person reads it');
    expect(after(`[op-reading] ${new Date().toISOString()} · OP · read the changed values`, 'OP')).not.toContain('a person reads it');
  });
});
