import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { parse, stringify } from 'yaml';
import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { addItem, assignItem, cellsReferencingDoc, claimItem, checklistEvidenceChain, checklistEvidenceRunLine, evidenceCommandOf, evidenceCommandResolution, evidenceFallbackNote, checklistGate, checklistHistory, cutChecklistGate, devVersion, inspectChecklistTargetPaths, lintDocRefs, listChecklist, normalizeRefs, noteDispatchSkip, ownerMatches, parseChecklistTargetPaths, parseOwner, parityGap, refRoots, postP0StallAlerts, removeItem, renderRefsStatus, seedFromRoadmap, setItem, setItemIfSnapshot, setItems, setMust, summarize, summarizeChecklist } from './checklist.js';
import { registerReleaseCommands } from '../cli/release-cli.js';
import { e4ReceiptOf } from '../kit/requirement-judge/contract-evidence.js';
import { EVIDENCE_COMMAND_POLICY_FLOOR, loadEvidenceCommandPolicy, parseEvidenceRunCommand } from './checklist-evidence-run.js';
import type { ChecklistItem } from './checklist.js';
import { collectChecklistEvidenceStages, registerReleaseChecklistReadCommands, type ChecklistEvidenceCommandRunner, type ChecklistEvidenceReader } from '../cli/release-checklist-read-cli.js';
import * as features from './feature-store.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { MsgStore } from '../msg/msg-store.js';
import { rolloverAtCutBoard } from './cut-rollover.js';

// These fixtures choose their own seat; do not inherit the invoking hand's authority.
let inheritedTrack: string | undefined;
beforeEach(() => { inheritedTrack = process.env.ELANOUS_TRACK; delete process.env.ELANOUS_TRACK; });
afterEach(() => { if (inheritedTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = inheritedTrack; });

const roots: string[] = [];
function root(): string { const dir = mkdtempSync(join(tmpdir(), 'release-checklist-')); roots.push(dir); setElanousConfigDir(dir); return dir; }
afterEach(() => { resetElanousConfigDir(); for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('PATH-SEPARATOR-MULTI: release checklist storage preserves comma, middle-dot, and semicolon target paths', async () => {
  root();
  const title = '대상 경로: src/release-loop/checklist.ts, src/self-dev/launch-preflight.ts · src/index.ts; src/cli/release-cli.ts\n- 완료 경계 코드: shared parser\n- 완료 경계 실물: isolated CLI storage\n- 완료 경계 증거 명령: bun test src/release-loop/checklist.test.ts';
  const expected = ['src/release-loop/checklist.ts', 'src/self-dev/launch-preflight.ts', 'src/index.ts', 'src/cli/release-cli.ts'];
  expect(parseChecklistTargetPaths(title)).toEqual(expected);
  expect(inspectChecklistTargetPaths({ title }, { existsAtMain: () => true }).targets).toEqual(expected);

  const program = new Command();
  registerReleaseCommands(program);
  await program.parseAsync(['release', 'checklist', '--version', '9.9.9', 'add', 'PATH-SEPARATOR-MULTI', title, '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts'], { from: 'user' });
  expect(listChecklist('9.9.9').items.find((item) => item.id === 'PATH-SEPARATOR-MULTI')?.title).toBe(title);
});

test('JUDGE-EVIDENCE-ACCEPT-SIM-RUN: marked SimKit and elan scenes are executable evidence', () => {
  expect(evidenceCommandOf({ doneCriterion: '완료 증거 명령: eln sim run supervisors/PRINCIPLES-DOOR' }))
    .toBe('eln sim run supervisors/PRINCIPLES-DOOR');
  expect(evidenceCommandOf({ title: '완료 경계 증거 명령: eln sim elan brd --scene BRD-DENY-LIST' }))
    .toBe('eln sim elan brd --scene BRD-DENY-LIST');
});

test('JUDGE-EVIDENCE-ACCEPT-SIM-RUN: reads persisted proof-command before legacy markers', async () => {
  root();
  const program = new Command();
  registerReleaseCommands(program);
  const proof = "eln sim run 'supervisors/PRINCIPLES-DOOR'";
  await program.parseAsync(['release', 'checklist', '--version', '9.9.9', 'add', 'SIM-PROOF',
    '완료 경계 증거 명령: bun test src/fixture.test.ts', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', proof], { from: 'user' });   // ops: a kind-less cell is a code cell the door asks a contract of
  expect(evidenceCommandOf(listChecklist('9.9.9').items[0]!)).toBe(proof);
});

test('JUDGE-EVIDENCE-ACCEPT-SIM-RUN: unrelated commands and unsafe scene arguments stay outside the allow-list', () => {
  for (const command of [
    'eln logs --since 24h',
    'eln sim run supervisors/PRINCIPLES-DOOR --touched',
    'eln sim run supervisors/../PRINCIPLES-DOOR',
    'eln sim elan brd --scene ./scene.yaml',
    'eln sim elan brd --scene BRD-DENY-LIST && bun test src/example.test.ts',
  ]) {
    expect(evidenceCommandOf({ title: `완료 경계 증거 명령: ${command}` })).toBeNull();
  }
  expect(evidenceCommandOf({
    doneProof: { universe: 'ops-synthetic', command: 'eln work who EXAMPLE' },
    doneCriterion: '완료 증거 명령: bun test src/example.test.ts',
  })).toBe('bun test src/example.test.ts');
});

test('JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: a doneProof outside the allow-list falls back to the done-when and says why', () => {
  const cell = {
    doneProof: { universe: 'sim', command: 'eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live' },
    doneCriterion: '완료 경계 증거 명령: bun test src/release-loop/checklist.test.ts',
  };
  const resolution = evidenceCommandResolution(cell);
  expect(resolution.command).toBe('bun test src/release-loop/checklist.test.ts');
  expect(resolution.source).toBe('done-when');
  expect(resolution.refused.map(r => r.source)).toEqual(['doneProof']);
  const note = evidenceFallbackNote(resolution)!;
  expect(note).toContain('doneProof «eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live» 허용 밖');
  expect(note).toContain('허용: stub|replay');
  expect(note.endsWith('→ done-when 폴백')).toBe(true);
  // the receipt carries the reason and still reads as the same E4 receipt
  const line = checklistEvidenceRunLine({ runId: 'r', at: '2026-12-12T11:00:00.000Z', cellId: 'C', command: resolution.command!, host: 'msb1', fallback: note });
  expect(line.endsWith(`· 폴백: ${note}`)).toBe(true);
  expect(e4ReceiptOf(line)).toEqual({ universe: 'test', command: 'bun test src/release-loop/checklist.test.ts' });
  // nothing passed over → no note · nothing allowed anywhere → the note says so
  expect(evidenceFallbackNote(evidenceCommandResolution({ doneCriterion: cell.doneCriterion }))).toBeNull();
  const none = evidenceCommandResolution({ doneProof: cell.doneProof, doneCriterion: '완료 증거 명령: eln logs --since 1h' });
  expect(none.command).toBeNull();
  expect(evidenceFallbackNote(none)).toContain('→ 실행할 증거 명령 없음');
  expect(none.refused.map(r => r.source)).toEqual(['doneProof', 'done-when']);
  // a refused «완료 증거 명령:» next to a named test file: the test runs, the refusal is still reported
  const both = evidenceCommandResolution({ doneCriterion: '완료 증거 명령: eln logs --since 1h · src/release-loop/checklist.test.ts' });
  expect(both.command).toBe('bun test src/release-loop/checklist.test.ts');
  expect(both.refused).toEqual([{ source: 'done-when', command: 'eln logs --since 1h', why: expect.any(String) }]);
});

test('JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: deterministic sim options come from judging.yaml evidence_command', () => {
  const policy = loadEvidenceCommandPolicy();
  expect(policy.simRunOptions).toEqual({ cell: 'identifier' });
  expect(policy.simElanOptions).toEqual({ scene: 'identifier', brain: ['stub', 'replay'] });
  // `eln work cell new` writes this doneProof form
  expect(parseEvidenceRunCommand('eln sim run supervisors/PRINCIPLES-DOOR --cell SOME-CELL'))
    .toEqual({ argv: ['eln', 'sim', 'run', 'supervisors/PRINCIPLES-DOOR', '--cell', 'SOME-CELL'] });
  expect(parseEvidenceRunCommand('eln sim elan brd --scene BRD-RATE-VS-STOCK --brain replay'))
    .toEqual({ argv: ['eln', 'sim', 'elan', 'brd', '--scene', 'BRD-RATE-VS-STOCK', '--brain', 'replay'] });
  expect(parseEvidenceRunCommand('eln sim elan brd --brain stub --scene BRD-RATE-VS-STOCK'))
    .toEqual({ argv: ['eln', 'sim', 'elan', 'brd', '--brain', 'stub', '--scene', 'BRD-RATE-VS-STOCK'] });
  for (const refused of [
    'eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live',
    'eln sim elan brd --scene A --scene B',
    'eln sim elan brd --cell X',
    'eln sim run supervisors/PRINCIPLES-DOOR --cell ../x',
    'eln sim run supervisors/PRINCIPLES-DOOR --cell',
    'eln sim run supervisors/PRINCIPLES-DOOR --cell X && rm -rf /',
  ]) expect(parseEvidenceRunCommand(refused)).toEqual({ refused: expect.any(String) });
  // the policy decides: the same command flips with the policy value
  expect(parseEvidenceRunCommand('eln sim run supervisors/PRINCIPLES-DOOR --cell X', { ...policy, simRunOptions: {} })).toEqual({ refused: expect.stringContaining('허용 밖 옵션: --cell') });
  expect(parseEvidenceRunCommand('eln sim elan brd --scene BRD-DENY-LIST --brain live', { ...policy, simElanOptions: { scene: 'identifier', brain: ['live'] } }))
    .toEqual({ argv: ['eln', 'sim', 'elan', 'brd', '--scene', 'BRD-DENY-LIST', '--brain', 'live'] });
});

test('evidence command patterns change acceptance only through judging.yaml', () => {
  const file = join(root(), 'judging.yaml');
  const { evidence_command } = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/judging.yaml'), 'utf8'));
  const commands = [
    'bun test src/example.test.ts',
    'eln sim run supervisors/PRINCIPLES-DOOR',
    'eln sim elan brd --scene BRD-DENY-LIST',
  ];
  for (const command of commands) expect(parseEvidenceRunCommand(command)).toHaveProperty('argv');
  Object.assign(evidence_command.patterns, {
    bun_test: 'verify +(?<paths>.+)',
    sim_run: 'check +(?<ref>[^ ]+)(?<tail>.*)',
    sim_elan: 'exercise +(?<agent>[^ ]+)(?<tail>.*)',
  });
  writeFileSync(file, stringify({ evidence_command }));
  const changed = loadEvidenceCommandPolicy(file);
  for (const command of commands) expect(parseEvidenceRunCommand(command, changed)).toHaveProperty('refused');
  expect(parseEvidenceRunCommand('verify src/example.test.ts', changed)).toEqual({ argv: ['bun', 'test', 'src/example.test.ts'] });
  expect(parseEvidenceRunCommand('eln check supervisors/PRINCIPLES-DOOR', changed))
    .toEqual({ argv: ['eln', 'sim', 'run', 'supervisors/PRINCIPLES-DOOR'] });
  expect(parseEvidenceRunCommand('eln exercise brd', changed)).toEqual({ argv: ['eln', 'sim', 'elan', 'brd'] });
  const invalid = join(root(), 'invalid.yaml');
  evidence_command.patterns.sim_run = '[';
  writeFileSync(invalid, stringify({ evidence_command }));
  expect(parseEvidenceRunCommand('verify src/example.test.ts', loadEvidenceCommandPolicy(invalid))).toHaveProperty('refused');
  for (const command of ['eln sim elan unknown-agent', 'eln sim elan brd --scene UNKNOWN', 'eln sim elan brd --scene DSP-LINT-REFUSED'])
    expect(parseEvidenceRunCommand(command)).toHaveProperty('refused');
});

test('JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: a malformed or partial evidence_command block falls back to the floor, never wider', () => {
  const dir = root();
  const bad = join(dir, 'judging.yaml');
  writeFileSync(bad, 'evidence_command:\n  sim_run_options:\n    cell: anything-goes\n');
  expect(loadEvidenceCommandPolicy(bad)).toEqual(EVIDENCE_COMMAND_POLICY_FLOOR);
  const partial = join(dir, 'partial.yaml');
  writeFileSync(partial, 'evidence_command:\n  sim_run_options:\n    cell: identifier\n');
  expect(loadEvidenceCommandPolicy(partial)).toEqual(EVIDENCE_COMMAND_POLICY_FLOOR);
  const missing = join(dir, 'absent.yaml');
  expect(loadEvidenceCommandPolicy(missing)).toEqual(EVIDENCE_COMMAND_POLICY_FLOOR);
});

test('JUDGE-EVIDENCE-ACCEPT-SIM-RUN: E4 run lines read the same with «명령:» and «증거 명령:» · doneProof names the E4 verification command', () => {
  const base = { runId: 'run-1', at: '2026-12-12T04:00:00.000Z', cellId: 'SIM-PROOF', host: 'msb1' };
  const sim = checklistEvidenceRunLine({ ...base, command: 'eln sim run simkit/DESIGN-PROJECT-REVERSE-TOKENS' });
  const test = checklistEvidenceRunLine({ ...base, command: 'bun test src/fixture.test.ts' });
  expect(sim).toContain('증거 명령: eln sim run');
  expect(e4ReceiptOf(sim)).toEqual({ universe: 'test', command: 'eln sim run simkit/DESIGN-PROJECT-REVERSE-TOKENS' });
  expect(e4ReceiptOf(test)).toEqual({ universe: 'test', command: 'bun test src/fixture.test.ts' });
  // a line written before this change (label «명령:» on an eln command) still reads
  expect(e4ReceiptOf(sim.replace('증거 명령:', '명령:'))?.command).toBe('eln sim run simkit/DESIGN-PROJECT-REVERSE-TOKENS');
  const item = { id: 'SIM-PROOF', title: 'no marker', status: 'yellow', updatedAt: base.at, updatedBy: 'test', evidence: '',
    doneProof: { universe: 'sim', command: "eln sim run 'simkit/DESIGN-PROJECT-REVERSE-TOKENS'" } } satisfies ChecklistItem;
  const e4 = collectChecklistEvidenceStages(item, () => ({ status: 1, stdout: '', stderr: '' })).find((stage) => stage.id === 'E4');
  expect(e4?.verificationCommand).toBe("eln sim run 'simkit/DESIGN-PROJECT-REVERSE-TOKENS'");
});

describe('release checklist ledger', () => {
  test('explicit checklist evidence provenance is appended without replacing human evidence', () => {
    root();
    addItem('9.9.9', { id: 'PROV', title: 'evidence source' });
    setItem('9.9.9', 'PROV', {
      evidence: 'sim green · run=run-1',
      provenance: { universe: 'sim', source: 'sim', device: 'ux-sim', scenario: 'graph-run', clock: 'sim' },
    }, 'UX');
    expect(listChecklist('9.9.9').items[0]?.evidence)
      .toBe('sim green · run=run-1\nprovenance: sim/sim · device=ux-sim · scenario=graph-run · clock=sim');
  });

  test('explicit checklist evidence provenance rejects a conflicting preexisting tag', () => {
    const sim = { universe: 'sim', source: 'sim', device: 'ux-sim', scenario: 'graph-run', clock: 'sim' } as const;
    root();
    addItem('9.9.9', { id: 'TAG-CONFLICT', title: 'tag conflict' });
    expect(() => setItem('9.9.9', 'TAG-CONFLICT', { evidence: 'human note\nprovenance: prod/real', provenance: sim }, 'UX'))
      .toThrow('근거 출처 꼬리표와 새 꼬리표가 충돌한다');
  });

  test('checklist evidence rejects duplicate provenance rows instead of trusting the first', () => {
    root();
    addItem('9.9.9', { id: 'TAG-DUPLICATE', title: 'duplicate provenance' });
    expect(() => setItem('9.9.9', 'TAG-DUPLICATE', {
      evidence: 'human note\nprovenance: sim/sim · device=ux-sim\nprovenance: prod/real',
    }, 'UX')).toThrow('근거에 출처 꼬리표가 중복됐다');
  });

  test('checklist evidence rejects malformed or unvalidated provenance rows at the save boundary', () => {
    root();
    addItem('9.9.9', { id: 'TAG-MALFORMED', title: 'malformed provenance' });
    for (const evidence of [
      'provenance: prod/real',
      'provenance: prod/real · device=x · scenario=y=z',
      'provenance: prod/real · device=x · scenario=y · device=z',
      'human note\nprovenance: prod/real · device=x · scenario=y',
    ]) {
      expect(() => setItem('9.9.9', 'TAG-MALFORMED', { evidence }, 'UX')).toThrow('잘못된 근거 출처 꼬리표');
    }
  });

  test('checklist evidence can replace legacy malformed provenance rows without trusting them', () => {
    const dir = root();
    addItem('9.9.9', { id: 'TAG-RECOVER', title: 'recover malformed provenance' });
    setItem('9.9.9', 'TAG-RECOVER', { evidence: 'original evidence' }, 'UX');
    const db = new Database(join(dir, 'release/features.sqlite'));
    try {
      db.query('UPDATE assignments SET evidence = ? WHERE feature_id = ? AND version = ?')
        .run('legacy evidence\nprovenance: prod/real · device=x · scenario=y=z', 'TAG-RECOVER', '9.9.9');
    } finally { db.close(); }

    setItem('9.9.9', 'TAG-RECOVER', { evidence: 'recovered evidence' }, 'UX');
    expect(listChecklist('9.9.9').items[0]?.evidence).toBe('recovered evidence');

    const db2 = new Database(join(dir, 'release/features.sqlite'));
    try {
      db2.query('UPDATE assignments SET evidence = ? WHERE feature_id = ? AND version = ?')
        .run('legacy again\nprovenance: prod/real · device=x · scenario=y=z', 'TAG-RECOVER', '9.9.9');
    } finally { db2.close(); }
    const sim = { universe: 'sim', source: 'sim', device: 'ux-sim', scenario: 'recovery' } as const;
    setItem('9.9.9', 'TAG-RECOVER', { provenance: sim }, 'UX');
    expect(listChecklist('9.9.9').items[0]?.evidence)
      .toBe('legacy again\nprovenance: sim/sim · device=ux-sim · scenario=recovery');
  });

  test('provenance-only evidence update persists the tag and a later evidence edit retains it', () => {
    root();
    addItem('9.9.9', { id: 'TAG-PRESERVE', title: 'tag preserve' });
    const sim = { universe: 'sim', source: 'sim', device: 'ux-sim', scenario: 'graph-run' } as const;
    setItem('9.9.9', 'TAG-PRESERVE', { provenance: sim }, 'UX');
    expect(listChecklist('9.9.9').items[0]?.evidence).toBe('provenance: sim/sim · device=ux-sim · scenario=graph-run');
    setItem('9.9.9', 'TAG-PRESERVE', { evidence: 'updated human evidence' }, 'UX');
    expect(listChecklist('9.9.9').items[0]?.evidence)
      .toBe('updated human evidence\nprovenance: sim/sim · device=ux-sim · scenario=graph-run');
  });

  test('CHECKLIST-EVIDENCE-CHAIN: any missing/unmeasurable stage fails closed without mutating the ledger', () => {
    root();
    addItem('9.9.9', { id: 'CHAIN', title: '대상 경로: src/a.ts\n- 완료 경계 실물: CLI 결과 확인\n- 완료 경계 증거 명령: bun test src/a.test.ts' });
    const before = listChecklist('9.9.9');
    const beforeHistory = checklistHistory('CHAIN');
    const item = before.items[0]!;
    const result = checklistEvidenceChain({ item, version: '9.9.9', stages: [
      { id: 'E1', state: 'missing', source: 'fixture: no merge receipt', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'merge가 없다' },
      { id: 'E3', state: 'observed', source: 'fixture: installed pin', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'pin is descendant' },
      { id: 'E4', state: 'missing', source: 'fixture: run ledger', measuredAt: '2026-10-25T00:00:00.000Z', reason: '같은 runId 사건이 없다' },
      { id: 'E5', state: 'observed', source: 'fixture: acceptance comparison', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'acceptance matched' },
    ] });
    expect(result.greenEligible).toBe(false);
    expect(result.reason).toContain('E1=missing');
    expect(result.reason).toContain('E4=missing');
    expect(listChecklist('9.9.9')).toEqual(before);
    expect(checklistHistory('CHAIN')).toEqual(beforeHistory);
  });

  test('CHECKLIST-EVIDENCE-CHAIN: an observed claim without source and timestamp cannot make a cell green-eligible', () => {
    const result = checklistEvidenceChain({ item: { id: 'CHAIN', title: 'x', status: 'yellow', updatedAt: '2026-10-25T00:00:00.000Z', updatedBy: 'test' }, version: '9.9.9', stages: [
      ...(['E1', 'E3', 'E4', 'E5'] as const).map((id) => ({ id, state: 'observed' as const, source: id === 'E4' ? null : 'fixture', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'fixture observed' })),
    ] });
    expect(result.greenEligible).toBe(false);
    expect(result.stages.find((stage) => stage.id === 'E4')).toMatchObject({ state: 'unmeasurable', reason: 'observed 판정에 유효한 출처와 측정 시각이 없다' });
  });

  test('CHECKLIST-EVIDENCE-CHAIN: default probes bind PR, installed pin ancestry, and exact NDJSON run event', () => {
    const mergeSha = 'a'.repeat(40);
    const pinSha = 'b'.repeat(40);
    const runId = 'run-12345678-1234-1234-1234-123456789abc';
    const calls: string[] = [];
    let logArgs: string[] = [];
    const runner: ChecklistEvidenceCommandRunner = (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'eln' && args[0] === 'gh') return { status: 0, stdout: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: mergeSha } }), stderr: '' };
      if (command === 'eln' && args[0] === '--version') return { status: 0, stdout: `0.2.37-dev.0 ${pinSha}`, stderr: '' };
      if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: '/repo/elanous\n', stderr: '' };
      if (command === 'git' && args[0] === 'remote') return { status: 0, stdout: 'git@github.com:ElanvitalAI/elanous.git\n', stderr: '' };
      if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
      if (command === 'git' && args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
      if (command === 'eln' && args[0] === 'logs') { logArgs = args; return { status: 0, stdout: `${JSON.stringify({ _meta: { count: 1 } })}\n${JSON.stringify({ event: 'complete', data: JSON.stringify({ runId }) })}\n`, stderr: '' }; }
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    };
    const item = { id: 'CHAIN', title: '완료 경계 실물: CLI 결과\n완료 경계 증거 명령: bun test src/a.test.ts', evidence: `PR #42 merge ${mergeSha}\nrunId ${runId} at=2026-10-25T10:00:00.000Z event=complete` } as ReturnType<typeof listChecklist>['items'][number];
    const stages = collectChecklistEvidenceStages(item, runner);
    expect(stages.map(({ id, state }) => [id, state])).toEqual([['E1', 'observed'], ['E3', 'observed'], ['E4', 'observed'], ['E5', 'missing']]);
    expect(calls.some((call) => call.includes('git merge-base --is-ancestor'))).toBe(true);
    expect(calls.some((call) => call.includes('git cat-file -e'))).toBe(true);
    expect(logArgs).toContain('--event');
    expect(logArgs).toContain('complete');
    expect(logArgs).toContain('--since');
    expect(logArgs).toContain('2026-10-25T09:30:00.000Z');
    expect(logArgs).toContain('--until');
    expect(logArgs).toContain('2026-10-25T10:30:00.000Z');
    expect(logArgs).not.toContain('--grep');
  });

  test('CHECKLIST-EVIDENCE-CHAIN: E3 accepts the product repository origin alias', () => {
    const mergeSha = 'a'.repeat(40);
    const pinSha = 'b'.repeat(40);
    const runner: ChecklistEvidenceCommandRunner = (command, args) => {
      if (command === 'eln' && args[0] === 'gh') return { status: 0, stdout: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: mergeSha } }), stderr: '' };
      if (command === 'eln' && args[0] === '--version') return { status: 0, stdout: pinSha, stderr: '' };
      if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: '/repo/product\n', stderr: '' };
      if (command === 'git' && args[0] === 'remote') return { status: 0, stdout: 'git@github.com:joosung80/elanous-agent.git\n', stderr: '' };
      if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
      if (command === 'git' && args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    };
    const item = { id: 'CHAIN', title: 'x', evidence: `PR #42 merge ${mergeSha}` } as ReturnType<typeof listChecklist>['items'][number];
    expect(collectChecklistEvidenceStages(item, runner).find(({ id }) => id === 'E3')).toMatchObject({ state: 'observed', reason: '설치본 pin이 merge SHA의 후손이다' });
  });

  test('CHECKLIST-EVIDENCE-CHAIN: E4 accepts missionId and taskId joins', () => {
    const cases = [['missionId', 'mission-123', 'missionId'], ['taskId', 'task-456', 'taskId'], ['RUNID', 'run-789', 'runId']] as const;
    for (const [label, id, expectedField] of cases) {
      let queried = '';
      let payloadKey: string = expectedField === 'missionId' ? 'taskId' : 'missionId';
      const runner: ChecklistEvidenceCommandRunner = (command, args) => {
        if (command === 'eln' && args[0] === 'logs') {
          queried = args.join(' ');
          return { status: 0, stdout: `${JSON.stringify({ event: 'complete', data: JSON.stringify({ [payloadKey]: id }) })}\n`, stderr: '' };
        }
        throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
      };
      const item = { id: 'CHAIN', title: '- 완료 경계 증거 명령: bun test src/a.test.ts', evidence: `${label}=${id} at=2026-10-25T10:00:00.000Z event=complete` } as ReturnType<typeof listChecklist>['items'][number];
      expect(collectChecklistEvidenceStages(item, runner).find(({ id }) => id === 'E4')).toMatchObject({ state: 'missing' });
      payloadKey = expectedField;
      expect(collectChecklistEvidenceStages(item, runner).find(({ id }) => id === 'E4')).toMatchObject({ state: 'observed' });
      expect(queried).toContain('--event complete');
      expect(queried).not.toContain('--grep');
    }
  });

  test('CHECKLIST-EVIDENCE-CHAIN: E4 is unmeasurable without a timestamp instead of scanning broad logs', () => {
    let logCalls = 0;
    const runner: ChecklistEvidenceCommandRunner = (command, args) => {
      if (command === 'eln' && args[0] === 'logs') { logCalls += 1; return { status: 0, stdout: '', stderr: '' }; }
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    };
    const item = { id: 'CHAIN', title: '- 완료 경계 증거 명령: bun test src/a.test.ts', evidence: 'PR mergedAt=2026-10-25T10:00:00.000Z\nrunId=run-12345678-1234-1234-1234-123456789abc event=complete' } as ReturnType<typeof listChecklist>['items'][number];
    expect(collectChecklistEvidenceStages(item, runner).find(({ id }) => id === 'E4')).toMatchObject({ id: 'E4', state: 'unmeasurable', reason: expect.stringContaining('ISO 시각') });
    expect(logCalls).toBe(0);
  });

  test('CHECKLIST-EVIDENCE-CHAIN: E5 accepts a boundary line without a markdown bullet', () => {
    const item = { id: 'CHAIN', title: '완료 경계 실물: CLI 결과 확인', evidence: '실물 확인: CLI 결과 확인' } as ReturnType<typeof listChecklist>['items'][number];
    expect(collectChecklistEvidenceStages(item, () => { throw new Error('unexpected external command'); }).find(({ id }) => id === 'E5')).toMatchObject({ state: 'observed', reason: '완료 경계 실물 문구가 기록된 근거와 일치한다' });
  });

  test('CHECKLIST-EVIDENCE-CHAIN: E3 is unmeasurable outside the elanous source repository', () => {
    const mergeSha = 'a'.repeat(40);
    const pinSha = 'b'.repeat(40);
    const runner: ChecklistEvidenceCommandRunner = (command, args) => {
      if (command === 'eln' && args[0] === 'gh') return { status: 0, stdout: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: mergeSha } }), stderr: '' };
      if (command === 'eln' && args[0] === '--version') return { status: 0, stdout: pinSha, stderr: '' };
      if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: '/repo/other\n', stderr: '' };
      if (command === 'git' && args[0] === 'remote') return { status: 0, stdout: 'git@github.com:someone/other.git\n', stderr: '' };
      if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    };
    const item = { id: 'CHAIN', title: 'x', evidence: `PR #42 merge ${mergeSha}` } as ReturnType<typeof listChecklist>['items'][number];
    expect(collectChecklistEvidenceStages(item, runner).find(({ id }) => id === 'E3')).toMatchObject({ state: 'unmeasurable' });
  });

  test('CHECKLIST-EVIDENCE-CHAIN: the default full CLI reports absent evidence without writes', async () => {
    root();
    addItem('9.9.9', { id: 'EMPTY-CHAIN', title: '운영 fixture' });
    const before = listChecklist('9.9.9');
    const beforeHistory = checklistHistory('EMPTY-CHAIN');
    const chunks: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try {
      const program = new Command(); registerReleaseCommands(program);
      await program.parseAsync(['release', 'checklist', '--version', '9.9.9', 'evidence', 'EMPTY-CHAIN', '--json'], { from: 'user' });
      const result = JSON.parse(chunks.join('')) as { greenEligible: boolean; stages: Array<{ id: string; state: string; source: string | null; measuredAt: string | null }> };
      expect(result.greenEligible).toBe(false);
      expect(result.stages.map(({ id, state }) => [id, state])).toEqual([['E1', 'missing'], ['E3', 'unmeasurable'], ['E4', 'missing'], ['E5', 'missing']]);
      expect(result.stages.every((stage) => stage.measuredAt !== null)).toBe(true);
      expect(listChecklist('9.9.9')).toEqual(before);
      expect(checklistHistory('EMPTY-CHAIN')).toEqual(beforeHistory);
    } finally { output.mockRestore(); }
  });

  test('CHECKLIST-EVIDENCE-CHAIN: full and lightweight production roots emit the same read-only fixture result', async () => {
    const config = root();
    addItem('9.9.9', { id: 'CHAIN', title: '대상 경로: src/a.ts\n- 완료 경계 실물: CLI 결과 확인\n- 완료 경계 증거 명령: bun test src/a.test.ts' });
    const fixtureReader: ChecklistEvidenceReader = () => [
      { id: 'E1', state: 'missing', source: 'fixture: no merge', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'merge가 없다' },
      { id: 'E3', state: 'observed', source: 'fixture: installed pin', measuredAt: '2026-10-25T00:00:00.000Z', reason: '후손 확인' },
      { id: 'E4', state: 'missing', source: 'fixture: run ledger', measuredAt: '2026-10-25T00:00:00.000Z', reason: 'run 이벤트 없음' },
      { id: 'E5', state: 'observed', source: 'fixture: acceptance comparison', measuredAt: '2026-10-25T00:00:00.000Z', reason: '문구 일치' },
    ];
    const original = listChecklist('9.9.9');
    const originalHistory = checklistHistory('CHAIN');
    const run = async (light: boolean): Promise<string> => {
      const chunks: string[] = [];
      const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
      try {
        const program = new Command();
        if (light) registerReleaseChecklistReadCommands(program, fixtureReader);
        else registerReleaseCommands(program, {}, {}, {}, {}, {}, {}, fixtureReader);
        await program.parseAsync(['release', 'checklist', '--version', '9.9.9', 'evidence', 'CHAIN', '--json'], { from: 'user' });
        return chunks.join('').trim();
      } finally { output.mockRestore(); }
    };
    try {
      const full = await run(false);
      const light = await run(true);
      expect(JSON.parse(full)).toEqual(JSON.parse(light));
      expect(JSON.parse(full)).toMatchObject({ id: 'CHAIN', greenEligible: false, stages: [{ id: 'E1', state: 'missing' }, { id: 'E3', state: 'observed' }, { id: 'E4', state: 'missing' }, { id: 'E5', state: 'observed' }] });
      expect(listChecklist('9.9.9')).toEqual(original);
      expect(checklistHistory('CHAIN')).toEqual(originalHistory);
    } finally { resetElanousConfigDir(); rmSync(config, { recursive: true, force: true }); }
  });

  const boundary = '\n- 완료 경계 코드: src/real.ts 변경\n- 완료 경계 실물: 설치본 호출\n- 완료 경계 증거 명령: bun test src/real.test.ts';
  test('ACCEPTANCE-FROM-VERIFY-MENU: a «완료 경계 실물» made only of merge sha / typecheck wording is warned (so --strict rejects it)', () => {
    const deps = { existsAtMain: (path: string) => path === 'src/real.ts' };
    const cell = (real: string) => `대상 경로: src/real.ts\n- 완료 경계 코드: src/real.ts 변경\n- 완료 경계 실물: ${real}\n- 완료 경계 증거 명령: bun test src/real.test.ts`;
    const rejected = '- 완료 경계 실물: merge sha·타입검사만으로는 실물이 아니다 — docs/goal-context/03-verification-menu.md 에서 동작을 재는 방법을 고른다';
    for (const real of ['PR 착지 · merge sha', 'merge sha 확인', 'tsc 0 errors', 'PR #29953 머지 ⊕ tsc 통과', '머지 sha 901ec231f2 · typecheck green', '`merge sha`', 'merge sha 확인했다', 'PR 착지했고 tsc 통과함', 'PR 착지 · merge sha 확인.', 'merge sha 확인!', 'tsc 통과…']) {
      expect(inspectChecklistTargetPaths({ title: cell(real) }, deps).warnings).toEqual([rejected]);
    }
    for (const real of ['설치본 호출', 'bun bin/elanous.mjs --test release resume --dry-run 이 계획을 낸다', 'merge sha 뒤 eln logs 로 이벤트 확인', 'PR 착지 후 TUI 화면에 배지가 뜬다']) {
      expect(inspectChecklistTargetPaths({ title: cell(real) }, deps).warnings).toEqual([]);
    }
  });

  test('CHECKLIST-PROOF-AMEND: set replaces a stored proof and contract, keeps the old value in history, and reopens a green cell', () => {
    root();
    const oldProof = { universe: 'test', command: 'bun test src/old.test.ts apps/desktop/src/old.test.ts' } as const;
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
    const stored: GoalContract = {
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'The claim written at registration', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof }],
    };
    addItem('9.9.9', { id: 'AMEND', title: 'Registered cell', doneCriterion: 'Registered criterion', doneProof: oldProof, contract: stored });
    const signed = listChecklist('9.9.9').items.find((row) => row.id === 'AMEND')!;
    setItemIfSnapshot('9.9.9', 'AMEND', { status: 'green', evidence: 'signed' }, 'JUDGE-BUTLER', { title: signed.title, status: signed.status, evidence: signed.evidence, contract: signed.contract, doneProof: signed.doneProof, doneCriterion: signed.doneCriterion });
    // a contract write on a signed cell is still the judge's door — the proof amendment below is what reopens it
    expect(() => setItem('9.9.9', 'AMEND', { contract: stored }, 'OP')).toThrow('judge-butler signature');
    const added: GoalContract = {
      ...stored,
      core: [...stored.core, { id: 'C2', claim: 'A claim added after registration', security4: 'none', proof }],
    };
    const nextProof = { universe: 'test', command: 'bun test src/new.test.ts' };
    setItem('9.9.9', 'AMEND', { status: 'yellow' }, 'OP');
    setItem('9.9.9', 'AMEND', { contract: added, reason: 'a claim added after registration' }, 'OP');
    const resigned = listChecklist('9.9.9').items.find((row) => row.id === 'AMEND')!;
    setItemIfSnapshot('9.9.9', 'AMEND', { status: 'green', evidence: 'signed again' }, 'JUDGE-BUTLER', { title: resigned.title, status: resigned.status, evidence: resigned.evidence, contract: resigned.contract, doneProof: resigned.doneProof, doneCriterion: resigned.doneCriterion });
    setItem('9.9.9', 'AMEND', { doneProof: nextProof, reason: 'the stored command spans two packages' }, 'OP');
    const board = listChecklist('9.9.9');
    const item = board.items.find((row) => row.id === 'AMEND')!;
    expect(item.doneProof).toEqual(nextProof);
    expect((item.contract satisfies GoalContract | undefined)?.core.map((row) => row.id)).toEqual(['C1', 'C2']);
    expect(item.status).toBe('yellow');
    const proofRow = board.history.filter((row) => row.id === 'AMEND' && row.field === 'doneProof').at(-1)!;
    const contractRow = board.history.filter((row) => row.id === 'AMEND' && row.field === 'contract').at(-1)!;
    const statusRow = board.history.filter((row) => row.id === 'AMEND' && row.field === 'status').at(-1)!;
    expect(proofRow.from).toEqual(oldProof);
    expect(proofRow.to).toEqual(nextProof);
    expect(proofRow.by).toBe('OP');
    expect(proofRow.reason).toBe('the stored command spans two packages');
    expect((contractRow.from as GoalContract).core.map((row) => row.id)).toEqual(['C1']);
    expect(contractRow.by).toBe('OP');
    expect(contractRow.reason).toBe('a claim added after registration');
    expect(statusRow).toMatchObject({ from: 'green', to: 'yellow', by: 'OP', reason: 'the stored command spans two packages' });
  }, 20_000);

  test('contract-only patches preserve saved completion fields', () => {
    root();
    const doneProof = { universe: 'test', command: 'bun test first.test.ts second.test.ts' } as const;
    addItem('9.9.9', { id: 'KEEP', title: 'Existing card', doneCriterion: 'Existing criterion', doneProof });
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
    const contract: GoalContract = {
      contract: 'goal-contract@1',
      sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Contract claim', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof }],
    };
    setItem('9.9.9', 'KEEP', { contract }, 'OP');
    expect(listChecklist('9.9.9').items[0]).toMatchObject({ contract, doneCriterion: 'Existing criterion', doneProof });
    setItem('9.9.9', 'KEEP', { contract, doneCriterion: 'Replacement', doneProof: null }, 'OP');
    expect(listChecklist('9.9.9').items[0]).toMatchObject({ doneCriterion: 'Replacement' });
    expect(listChecklist('9.9.9').items[0]?.doneProof).toBeUndefined();
    // the first contract write loads the sim scene registry cold (1–5 s by host load · main too) — 12-12 aws2 timed out at 5 s
  }, 20_000);

  test('a new sim device does not turn the cell completion into the device build (#43818 review r3)', () => {
    root();
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
    addItem('9.9.9', { id: 'NEWDEV', title: 'New device cell', contract: {
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
      core: [{ id: 'C1', claim: 'The real work', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof }],
    } as GoalContract });
    const item = listChecklist('9.9.9').items.find((i) => i.id === 'NEWDEV')!;
    expect(item.contract?.core.map((row) => row.id)).toEqual(['C0', 'C1']);
    expect(item.doneCriterion).toBe('The real work (+1 core with its own proof in contract)'); // C0 keeps its own build proof
    expect(item.doneProof).toEqual({ universe: 'sim', command: "eln sim run 'supervisors/GOAL-CONTRACT-DOOR'" });
  });

  test('a bulk contract-only set keeps each card\'s own completion fields (#43818 review: the patch is per card)', () => {
    root();
    const proofA = { universe: 'test', command: 'bun test a.test.ts' } as const;
    const proofB = { universe: 'sim', command: 'eln sim run supervisors/GOAL-CONTRACT-DOOR' } as const;
    addItem('9.9.9', { id: 'BULK-A', title: 'A', doneCriterion: 'A criterion', doneProof: proofA });
    addItem('9.9.9', { id: 'BULK-B', title: 'B', doneCriterion: 'B criterion', doneProof: proofB });
    addItem('9.9.9', { id: 'BULK-C', title: 'C' });
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
    const contract: GoalContract = {
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Contract claim', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof }],
    };
    setItems('9.9.9', ['BULK-A', 'BULK-B', 'BULK-C'], { contract }, 'OP');
    const by = new Map(listChecklist('9.9.9').items.map((i) => [i.id, i]));
    expect(by.get('BULK-A')).toMatchObject({ doneCriterion: 'A criterion', doneProof: proofA, contract });
    expect(by.get('BULK-B')).toMatchObject({ doneCriterion: 'B criterion', doneProof: proofB, contract });
    // a card with no completion takes the contract's own completion, and only that card
    expect(by.get('BULK-C')).toMatchObject({ doneCriterion: 'Contract claim', contract });
  });

  test('CELL-PATH-GATE: shadow warning names missing origin/main paths and existing title/ref/merged PR candidates', () => {
    const existing = new Set(['src/real.ts', 'src/ref.ts', 'src/merged.ts', 'src/view.vue', 'bin/eln', 'Makefile']);
    const deps = {
      existsAtMain: (path: string) => existing.has(path),
      objectTypeAtMain: (path: string): 'blob' | 'tree' | null => path === 'src/release-loop' || path === 'src/example.ts' ? 'tree' : existing.has(path) ? 'blob' : null,
      mergedPrFiles: (number: number) => number === 12345 ? ['src/merged.ts', 'src/gone.ts'] : [],
    };
    const result = inspectChecklistTargetPaths({ title: `대상 경로: src/missing.ts · src/real.ts\n경계: src/ref.ts${boundary}`, evidence: '병합 #12345', refs: ['src/ref.ts#part'] }, deps);
    expect(result.targets).toEqual(['src/missing.ts', 'src/real.ts']);
    expect(result.warnings).toEqual(['src/missing.ts: origin/main에 없는 파일 · 신설: 줄에 해당 경로 선언 필요']);
    expect(result.candidates).toEqual(['src/real.ts', 'src/ref.ts', 'src/merged.ts']);
    expect(inspectChecklistTargetPaths({ title: `작업 설명${boundary}`, refs: ['src/ref.ts'] }, deps).warnings).toEqual(['첫 줄 대상 경로가 없다']);
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/missing.ts\n신설: src/missing.ts${boundary}` }, deps).warnings).toEqual([]);
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/missing.ts${boundary}\n신설: src/missing.ts` }, deps).warnings)
      .toContain('신설: 선언은 제목 둘째 줄에만 둔다');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/missing.ts\n신설: 신규 모듈${boundary}` }, deps).warnings).toContain('src/missing.ts: origin/main에 없는 파일 · 신설: 줄에 해당 경로 선언 필요');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/missing.ts\n신설: src/missing.ts · 신규 모듈${boundary}` }, deps).warnings)
      .toContain('신규 모듈: 신설: 경로가 첫 줄 대상에 없다');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/release-loop\n신설: src/release-loop${boundary}` }, deps).warnings)
      .toContain('src/release-loop: origin/main의 디렉터리는 파일 대상이 아니다');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/example.ts\n신설: src/example.ts${boundary}` }, deps).warnings)
      .toContain('src/example.ts: origin/main의 디렉터리는 파일 대상이 아니다');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: bin/new-tool\n신설: bin/new-tool${boundary}` }, deps).warnings).toEqual([]);
    expect(inspectChecklistTargetPaths({ title: `대상 경로: new-tool\n신설: new-tool${boundary}` }, deps).warnings).toEqual([]);
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/real.ts\n신설: src/real.ts${boundary}` }, deps).warnings).toContain('src/real.ts: 이미 있는 파일은 신설:에서 뺀다');
    expect(inspectChecklistTargetPaths({ title: `대상 경로: src/view.vue · bin/eln · Makefile${boundary}` }, deps).warnings).toEqual([]);
    const commaSeparated = inspectChecklistTargetPaths({ title: `대상 경로: src/real.ts, src/ref.ts${boundary}` }, deps);
    expect(commaSeparated.targets).toEqual(['src/real.ts', 'src/ref.ts']);
    expect(commaSeparated.warnings).toEqual([]);
    expect(inspectChecklistTargetPaths({ title: `설명만 있음\n신설:${boundary}` }, deps).warnings).toEqual(['첫 줄 대상 경로가 없다', '신설: (빈 항목): 정확한 새 파일 경로가 아니다']);
    expect(inspectChecklistTargetPaths({ title: '대상 경로: src/real.ts', dispatchKind: 'code' }, deps).warnings).toHaveLength(3);
    expect(inspectChecklistTargetPaths({ title: '운영 판정', dispatchKind: 'ops' }, deps).warnings).toEqual([]);
  });

  test('dispatcher skip evidence is atomic, idempotent, and bound to the rejected title', () => {
    root();
    addItem('9.9.9', { id: 'PATH', title: 'old title' });
    setItem('9.9.9', 'PATH', { evidence: '사람 근거' }, 'TC');
    noteDispatchSkip('9.9.9', 'PATH', 'src/a.ts (없음)', 'old title', 'OP');
    noteDispatchSkip('9.9.9', 'PATH', 'src/a.ts (없음)', 'old title', 'OP');
    expect(listChecklist('9.9.9').items.find((item) => item.id === 'PATH')?.evidence).toMatch(/^사람 근거\n디스패처 건너뜀 \[[a-f0-9]{16}\]: src\/a\.ts \(없음\)$/);
    expect(checklistHistory('PATH').filter((entry) => entry.field === 'evidence')).toHaveLength(2);
    expect(() => noteDispatchSkip('9.9.9', 'PATH', 'src/b.ts (이미 있음)', 'other title', 'OP'))
      .toThrow('칸 제목이 바뀌어');
    expect(listChecklist('9.9.9').items.find((item) => item.id === 'PATH')?.evidence).toContain('src/a.ts (없음)');
  });

  test('dispatcher note preserves human formatting and retitle removes only its managed line', () => {
    root();
    const human = '디스패처 건너뜀: 사람이 쓴 설명\n\n사람 근거\n';
    addItem('9.9.9', { id: 'PATH', title: 'old title' });
    setItem('9.9.9', 'PATH', { evidence: human }, 'TC');
    noteDispatchSkip('9.9.9', 'PATH', 'missing file', 'old title', 'OP');
    expect(listChecklist('9.9.9').items[0]?.evidence?.startsWith(human)).toBe(true);
    features.retitle('PATH', 'new title', 'TC');
    expect(listChecklist('9.9.9').items[0]).toMatchObject({ title: 'new title', evidence: human });
    expect(() => noteDispatchSkip('9.9.9', 'PATH', 'new refusal', 'old title', 'OP'))
      .toThrow('칸 제목이 바뀌어');
    expect(listChecklist('9.9.9').items[0]?.evidence).toBe(human);
  });

  test('a two-core contract with different proofs does not fold the second claim into the first proof (#43790 review must-fix)', () => {
    root();
    const proof = (ref: string) => ({ kind: 'test' as const, ref, status: 'exists' as const });
    addItem('9.9.9', { id: 'TWO', title: 'two cores', dispatchKind: 'code', contract: { contract: 'goal-contract@1', core: [
      { id: 'C1', claim: 'First claim', security4: 'none', proof: proof('src/release-loop/checklist.test.ts') },
      { id: 'C2', claim: 'Second claim', security4: 'none', proof: proof('src/release-loop/feature-store.test.ts') },
    ], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }] } });
    const two = listChecklist('9.9.9').items.find((item) => item.id === 'TWO')!;
    expect(two.doneProof).toEqual({ universe: 'test', command: "bun test 'src/release-loop/checklist.test.ts'" });
    expect(two.doneCriterion).toBe('First claim (+1 core with its own proof in contract)');
    expect(two.contract?.core.map((row) => row.proof.ref)).toEqual(['src/release-loop/checklist.test.ts', 'src/release-loop/feature-store.test.ts']);
    addItem('9.9.9', { id: 'SHARED', title: 'shared proof', dispatchKind: 'code', contract: { contract: 'goal-contract@1', core: [
      { id: 'C1', claim: 'First claim', security4: 'none', proof: proof('src/release-loop/checklist.test.ts') },
      { id: 'C2', claim: 'Second claim', security4: 'none', proof: proof('src/release-loop/checklist.test.ts') },
    ], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }] } });
    expect(listChecklist('9.9.9').items.find((item) => item.id === 'SHARED')?.doneCriterion).toBe('First claim · Second claim');
    const withCommand = (command: string) => ({ ...proof('src/release-loop/checklist.test.ts'), command });
    addItem('9.9.9', { id: 'CMD', title: 'same file, other command', dispatchKind: 'code', contract: { contract: 'goal-contract@1', core: [
      { id: 'C1', claim: 'First claim', security4: 'none', proof: withCommand("bun test src/release-loop/checklist.test.ts -t 'first'") },
      { id: 'C2', claim: 'Second claim', security4: 'none', proof: withCommand("bun test src/release-loop/checklist.test.ts -t 'second'") },
    ], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }] } });
    const cmd = listChecklist('9.9.9').items.find((item) => item.id === 'CMD')!;
    expect(cmd.doneCriterion).toBe('First claim (+1 core with its own proof in contract)');
    expect(cmd.doneProof?.command).toBe("bun test src/release-loop/checklist.test.ts -t 'first'");
  });

  test('CELL-PATH-GATE: dispatch kind persists apart from screen/postpub and leaves release gates unchanged', () => {
    root();
    addItem('9.9.9', { id: 'SCREEN', title: 'screen', kind: 'screen', dispatchKind: 'ops' });
    addItem('9.9.9', { id: 'POST', title: 'postpub', kind: 'postpub', dispatchKind: 'measure', priority: 'P0', doneProof: { universe: 'ops-synthetic', command: 'eln sim run postpub' } });
    addItem('9.9.9', { id: 'CODE', title: 'code', dispatchKind: 'code', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The fixture completes', security4: 'none', proof: { kind: 'test', ref: 'src/release-loop/checklist.test.ts', status: 'exists' } }], sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }] } });
    setItem('9.9.9', 'SCREEN', { status: 'green' }, 'JUD-3'); // 출처: #134310 ② — green 씨앗은 판정자 by
    expect(() => setItem('9.9.9', 'CODE', { status: 'green' }, 'JUD-3')).toThrow('Contract cell green = judge-butler signature');
    const code = listChecklist('9.9.9').items.find((item) => item.id === 'CODE')!;
    setItemIfSnapshot('9.9.9', 'CODE', { status: 'green', evidence: 'signed' }, 'JUDGE-BUTLER', {
      title: code.title, status: code.status, evidence: code.evidence,
      contract: code.contract, doneProof: code.doneProof, doneCriterion: code.doneCriterion,
    });
    const rows = listChecklist('9.9.9').items;
    expect(rows.find((item) => item.id === 'SCREEN')).toMatchObject({ kind: 'screen', dispatchKind: 'ops' });
    expect(rows.find((item) => item.id === 'POST')).toMatchObject({ kind: 'postpub', dispatchKind: 'measure' });
    expect(rows.find((item) => item.id === 'CODE')).toMatchObject({ dispatchKind: 'code' });
    expect(summarizeChecklist(listChecklist('9.9.9'))).toMatchObject({ green: 2, yellow: 1 });
    expect(checklistGate('9.9.9')).toMatchObject({ ok: true, postpub: ['POST'], parity: [{ id: 'SCREEN', why: '근거에 짝: 줄이 없다' }] });
    setItem('9.9.9', 'CODE', { dispatchKind: 'decision' }, 'MK');
    expect(listChecklist('9.9.9').items.find((item) => item.id === 'CODE')?.dispatchKind).toBe('decision');
    expect(() => addItem('9.9.9', { id: 'BAD', title: 'bad', dispatchKind: 'bogus' as 'code' })).toThrow('잘못된 발사 종류');
  });
  test('predecessors: an id from any version is accepted, an id from no version is refused on add and set (CELL-DEPENDS-ID)', () => {
    root();
    addItem('0.2.18', { id: 'BASE', title: 'base in another version' });
    addItem('0.2.19', { id: 'SAME', title: 'base in this version' });
    addItem('0.2.19', { id: 'DEP', title: 'depends across versions', predecessors: ['BASE', 'SAME'] });
    expect(listChecklist('0.2.19').items.find((item) => item.id === 'DEP')?.predecessors).toEqual(['BASE', 'SAME']);
    expect(() => addItem('0.2.19', { id: 'GHOST', title: 'ghost dep', predecessors: ['NO-SUCH-CELL'] })).toThrow('없는 선행 칸: NO-SUCH-CELL');
    expect(listChecklist('0.2.19').items.some((item) => item.id === 'GHOST')).toBe(false);
    const before = JSON.stringify(listChecklist('0.2.19').items.find((item) => item.id === 'DEP'));
    expect(() => setItem('0.2.19', 'DEP', { predecessors: ['BASE', 'NO-SUCH-CELL'] }, 'MK')).toThrow(CliUserError);
    expect(JSON.stringify(listChecklist('0.2.19').items.find((item) => item.id === 'DEP'))).toBe(before);
    setItem('0.2.19', 'DEP', { predecessors: ['BASE'] }, 'MK');
    expect(listChecklist('0.2.19').items.find((item) => item.id === 'DEP')?.predecessors).toEqual(['BASE']);
    expect(() => setItem('0.2.19', 'DEP', { predecessors: ['DEP'] }, 'MK')).toThrow('잘못된 선행 칸');
    setItem('0.2.19', 'DEP', { predecessors: [] }, 'MK');
    expect(listChecklist('0.2.19').items.find((item) => item.id === 'DEP')?.predecessors).toEqual([]);
  });

  test('refs: --ref adds real repo documents once, rejects missing paths, and stays absent on cells without refs', () => {
    root();
    addItem('0.2.18', { id: 'R1', title: 'refs cell', refs: ['package.json'] });
    addItem('0.2.18', { id: 'R0', title: 'no refs' });
    setItem('0.2.18', 'R1', { refs: ['package.json', 'src/release-loop/checklist.ts#normalizeRefs', 'src/release-loop/checklist.ts#normalizeRefs'] }, 'MK');
    expect(listChecklist('0.2.18').items.find((item) => item.id === 'R1')?.refs).toEqual(['package.json', 'src/release-loop/checklist.ts#normalizeRefs']);
    expect(listChecklist('0.2.18').history.filter((entry) => entry.id === 'R1' && entry.field === 'refs')).toHaveLength(1);
    const before = JSON.stringify(listChecklist('0.2.18').items.find((item) => item.id === 'R1'));
    expect(() => setItem('0.2.18', 'R1', { refs: ['docs/no-such-doc.md'] }, 'MK')).toThrow(CliUserError);
    expect(() => setItem('0.2.18', 'R1', { refs: ['../outside.md'] }, 'MK')).toThrow(CliUserError);
    expect(() => setItem('0.2.18', 'R1', { refs: ['src/../package.json'] }, 'MK')).toThrow(CliUserError);
    expect(() => setItem('0.2.18', 'R1', { refs: ['src'] }, 'MK')).toThrow(CliUserError);
    expect(JSON.stringify(listChecklist('0.2.18').items.find((item) => item.id === 'R1'))).toBe(before);
    expect(Object.keys(listChecklist('0.2.18').items.find((item) => item.id === 'R0')!)).not.toContain('refs');
  });

  test('MUST-TAG-LEDGER: MUST 한 행과 기존 non-MUST 한 행이 함께 왕복하고 빈 effect 를 거부한다', () => {
    root();
    const version = '9.9.9';
    addItem(version, { id: 'MUST', title: 'must cell', owner: 'TC' });
    addItem(version, { id: 'PLAIN', title: 'plain cell' });
    const plainBefore = JSON.stringify(listChecklist(version).items.find((item) => item.id === 'PLAIN'));
    const plainHistoryBefore = checklistHistory('PLAIN');
    const effects = ['권한 없는 착지 거부', '판당 상한 초과 거부'];

    const written = setMust(version, 'MUST', { version, reason: '권한·상한 판단 기준', effect: effects[0]! }, 'OP');
    const expected = { version, reason: '권한·상한 판단 기준', setBy: 'OP', setAt: expect.any(String) as unknown as string, effect: effects[0]! };
    expect(written.items.find((item) => item.id === 'MUST')?.must).toEqual(expected);
    expect(Object.keys(written.items.find((item) => item.id === 'MUST')!.must!)).toEqual(['version', 'reason', 'setBy', 'setAt', 'effect']);

    // 생산 읽기 경로(listChecklist)가 원장 events 에서 MUST 를 복원한다.
    const snapshot = listChecklist(version);
    expect(snapshot.items.find((item) => item.id === 'MUST')?.must).toEqual(expected);
    // 기존 non-MUST 행: 직렬화·history 변화 0.
    expect(JSON.stringify(snapshot.items.find((item) => item.id === 'PLAIN'))).toBe(plainBefore);
    expect(Object.keys(snapshot.items.find((item) => item.id === 'PLAIN')!)).not.toContain('must');
    expect(checklistHistory('PLAIN')).toEqual(plainHistoryBefore);

    // history 왕복: 재조회해도 MUST 이력의 전체 값이 그대로다.
    const entries = checklistHistory('MUST').filter((entry) => entry.field === 'must');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ by: 'OP', from: null, to: expected });
    // 이력과 칸 두 읽기 경로가 같은 MUST 값을 낸다.
    expect(entries[0]?.to).toEqual(snapshot.items.find((item) => item.id === 'MUST')?.must);

    // 변경은 from(이전 전체 값) → to(새 전체 값)로 남고, 읽기는 마지막 값을 복원한다.
    setMust(version, 'MUST', { version, reason: '권한·상한 판단 기준', effect: effects[1]! }, 'TC');
    const changed = checklistHistory('MUST').filter((entry) => entry.field === 'must');
    expect(changed).toHaveLength(2);
    expect(changed[1]).toMatchObject({ by: 'TC', from: expected, to: { ...expected, setBy: 'TC', effect: effects[1]! } });
    expect(listChecklist(version).items.find((item) => item.id === 'MUST')?.must).toEqual({ ...expected, setBy: 'TC', effect: effects[1]! });

    // 빈 effect 는 거부하고 원장을 바꾸지 않는다.
    const before = JSON.stringify(listChecklist(version));
    for (const effect of ['', '   ', '\n\t']) {
      expect(() => setMust(version, 'PLAIN', { version, reason: '이유', effect }, 'OP')).toThrow('MUST 효과가 비었다');
    }
    expect(() => setMust(version, 'ABSENT', { version, reason: '이유', effect: '효과' }, 'OP')).toThrow('없는 칸: ABSENT');
    expect(() => setMust(version, 'PLAIN', { version, reason: '이유', effect: '효과' }, ' ')).toThrow('MUST 기록 주체가 비었다');
    expect(JSON.stringify(listChecklist(version))).toBe(before);
    expect(checklistHistory('MUST').filter((entry) => entry.field === 'must')).toEqual(changed);
  });

  test('cellsReferencingDoc derives one row per citing cell across versions, matches #section exactly, and never writes', () => {
    root();
    addItem('0.2.18', { id: 'A', title: 'a', refs: ['package.json#§1'] });
    addItem('0.2.19', { id: 'B', title: 'b', refs: ['package.json'] });
    addItem('0.2.18', { id: 'C', title: 'c' });
    addItem('0.2.18', { id: 'D', title: 'd', refs: ['src/release-loop/checklist.ts'] });
    const historyBefore = listChecklist('0.2.18').history.length;
    const snapshots = () => [listChecklist('0.2.18'), listChecklist('0.2.19')];
    const keys = (rows: ReturnType<typeof cellsReferencingDoc>) => rows.map(({ version, id, section }) => [version, id, section]);
    const rows = cellsReferencingDoc('package.json', snapshots());
    expect(keys(rows)).toEqual([['0.2.18', 'A', '§1'], ['0.2.19', 'B', null]]);
    expect(rows[0]).toMatchObject({ title: 'a', status: 'yellow', owner: null });
    expect(keys(cellsReferencingDoc('package.json#§1', snapshots()))).toEqual([['0.2.18', 'A', '§1']]);
    expect(cellsReferencingDoc('docs/no-such-doc.md', snapshots())).toEqual([]);
    const lines = renderRefsStatus(rows).split('\n');
    expect(lines[0]).toBe('| 판 | 칸 | 상태 | 절 | 제목 |');
    expect(lines.slice(2)).toEqual(['| 0.2.18 | A | yellow | §1 | a |', '| 0.2.19 | B | yellow | - | b |']);
    expect(listChecklist('0.2.18').history.length).toBe(historyBefore);
  });

  test('cellsReferencingDoc keeps one row per cell when a cell cites several sections of the same document', () => {
    root();
    addItem('0.2.18', { id: 'M', title: 'multi', refs: ['package.json#§1', 'package.json#§2', 'src/release-loop/checklist.ts'] });
    addItem('0.2.18', { id: 'W', title: 'whole', refs: ['package.json#§3', 'package.json'] });
    const rows = cellsReferencingDoc('package.json', [listChecklist('0.2.18')]);
    expect(rows.map(({ id, section }) => [id, section])).toEqual([['M', '§1 · §2'], ['W', null]]);
    expect(cellsReferencingDoc('package.json#§2', [listChecklist('0.2.18')]).map(({ id, section }) => [id, section])).toEqual([['M', '§2']]);
  });

  test('lintDocRefs finds uncovered A2/A3 and dangling Z9 across versions without writing', () => {
    root();
    addItem('0.2.18', { id: 'A', title: 'covered', refs: ['package.json#A1'] });
    addItem('0.2.19', { id: 'Z', title: 'dangling', refs: ['./package.json#Z9', 'package.json'] });
    addItem('0.2.19', { id: 'W', title: 'whole only', refs: ['package.json'] });
    addItem('0.2.19', { id: 'OTHER', title: 'another document', refs: ['src/release-loop/checklist.ts#A2'] });
    const checklists = [listChecklist('0.2.18'), listChecklist('0.2.19')];
    const before = JSON.stringify(checklists);
    const doc = '# RFC\n## A1. first\n### A2. second\n#### A3. third\n# not a section\n##### A4. too deep\nbody ## Z9. not a heading\n';
    expect(lintDocRefs('./package.json', doc, checklists)).toEqual({
      sections: ['A1', 'A2', 'A3'],
      uncoveredSections: ['A2', 'A3'],
      danglingRefs: [{ version: '0.2.19', id: 'Z', ref: './package.json#Z9' }],
    });
    expect(lintDocRefs('package.json', '### A2b. middle\n', [])).toEqual({ sections: ['A2b'], uncoveredSections: ['A2b'], danglingRefs: [] });
    expect(lintDocRefs('package.json', '## B1: colon title\n', []).sections).toEqual(['B1']);
    expect(JSON.stringify(checklists)).toBe(before);
    expect([listChecklist('0.2.18'), listChecklist('0.2.19')]).toEqual(checklists);
  });

  test('lintDocRefs ignores headings inside fenced code and treats refs to fenced examples as dangling', () => {
    root();
    addItem('0.2.18', { id: 'EXAMPLE', title: 'example only', refs: ['package.json#Z9'] });
    addItem('0.2.19', { id: 'REAL', title: 'real section', refs: ['package.json#A1'] });
    const doc = [
      '## A1. actual',
      '```markdown',
      '### Z9. example, not a section',
      '```',
      '~~~md',
      '#### T8. another example',
      '~~~',
      '## A2. actual but uncited',
    ].join('\n');
    expect(lintDocRefs('package.json', doc, [listChecklist('0.2.18'), listChecklist('0.2.19')])).toEqual({
      sections: ['A1', 'A2'],
      uncoveredSections: ['A2'],
      danglingRefs: [{ version: '0.2.18', id: 'EXAMPLE', ref: 'package.json#Z9' }],
    });
  });

  test('lintDocRefs recognizes Markdown headings indented one to three spaces without dangling their refs', () => {
    root();
    addItem('0.2.18', { id: 'INDENT', title: 'indented heading', refs: ['package.json#A1'] });
    const doc = '  ## A1. first\n ### A2. second\n   #### A3. third\n    ## Z9. code, not a heading\n';
    expect(lintDocRefs('package.json', doc, [listChecklist('0.2.18')])).toEqual({
      sections: ['A1', 'A2', 'A3'],
      uncoveredSections: ['A2', 'A3'],
      danglingRefs: [],
    });
  });

  test('lintDocRefs keeps dotted numeric section identifiers distinct and matches exact refs', () => {
    root();
    addItem('0.2.18', { id: 'NUM', title: 'numeric section', refs: ['package.json#2.1'] });
    addItem('0.2.19', { id: 'BAD', title: 'missing numeric section', refs: ['package.json#2.3'] });
    const checklists = [listChecklist('0.2.18'), listChecklist('0.2.19')];
    expect(lintDocRefs('package.json', '## 2.1. First\n## 2.2 Second\n', checklists)).toEqual({
      sections: ['2.1', '2.2'],
      uncoveredSections: ['2.2'],
      danglingRefs: [{ version: '0.2.19', id: 'BAD', ref: 'package.json#2.3' }],
    });
  });

  test('checklistHistory unifies cross-version moves, timestamps and reasons without mixing ids', () => {
    const dir = root();
    expect(checklistHistory('K1')).toEqual([]);
    addItem('0.2.9', { id: 'K1', title: 'carry' });
    addItem('0.2.9', { id: 'OTHER', title: 'unrelated' });
    setItem('0.2.9', 'K1', { evidence: '#first' }, 'TC');
    features.move('K1', '0.2.9', '0.2.10', 'OP', '', '', 'next cut');
    setItem('0.2.10', 'K1', { evidence: '#revised' }, 'TC');
    features.move('K1', '0.2.10', '0.2.11', 'OP', '', '', 'needs more work');
    const entries = checklistHistory('K1');
    expect(entries.filter(entry => entry.field !== 'writer').map((entry) => [entry.version, entry.field])).toEqual([
      ['0.2.9', 'add'], ['0.2.9', 'evidence'], ['0.2.10', 'move'], ['0.2.10', 'evidence'], ['0.2.11', 'move'],
    ]);
    expect(entries.filter(entry => entry.field === 'writer').map(entry => entry.version).sort()).toEqual(['0.2.10', '0.2.11']);
    expect(entries.filter((entry) => entry.field === 'move').map(({ from, to, at, reason }) => ({ from, to, at, reason }))).toEqual([
      { from: '0.2.9', to: '0.2.10', at: expect.any(String), reason: 'next cut' },
      { from: '0.2.10', to: '0.2.11', at: expect.any(String), reason: 'needs more work' },
    ]);
    expect(entries.every((entry) => entry.id === 'K1' && !Number.isNaN(Date.parse(entry.at)))).toBe(true);
    expect(entries.every((entry, index) => index === 0 || entry.at >= entries[index - 1]!.at)).toBe(true);
    expect(listChecklist('0.2.11').history.filter(entry => entry.field === 'move').at(-1)).toMatchObject({ field: 'move', reason: 'needs more work' });
    expect(checklistHistory('OTHER').map((entry) => entry.field)).toEqual(['add']);
    const db = new Database(join(dir, 'release/features.sqlite'));
    try {
      expect(db.query('SELECT reason FROM events WHERE feature_id = ? AND field = ? ORDER BY seq').all('K1', 'move'))
        .toEqual([{ reason: 'next cut' }, { reason: 'needs more work' }]);
    } finally { db.close(); }
    expect(checklistHistory('K1')).toEqual(entries);
  });

  test('cut gate carries OP-recorded P0 known-issue and observes the last decision without changing checklistGate', () => {
    root();
    const version = '9.9.9';
    addItem(version, { id: 'P0KNOWN', title: 'known defect', priority: 'P0' });
    setItem(version, 'P0KNOWN', { disposition: 'known-issue', evidence: 'documented defect' }, 'OP');
    const decision = [...listChecklist(version).history].reverse().find((entry) => entry.id === 'P0KNOWN' && entry.field === 'disposition');
    expect(decision).toMatchObject({ by: 'OP', to: 'known-issue' });
    const raw = checklistGate(version);
    const logs: unknown[] = [];
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      if (category === 'release-loop.checklist' && event === 'p0-known-issue-allowed') logs.push(data);
    });
    try {
      const cut = cutChecklistGate(version, '2026-10-06T20:30:00.000Z', new Date('2026-10-06T21:00:00.000Z'));
      expect(cut).toMatchObject({ ok: true, blocked: [], moved: [], undecided: [], autoMoved: [], knownIssues: [{ id: 'P0KNOWN', title: 'known defect', evidence: 'documented defect' }] });
      expect(logs).toEqual([{ version, id: 'P0KNOWN', by: 'OP', at: decision!.at }]);
      expect(checklistGate(version)).toEqual(raw);
    } finally { spy.mockRestore(); }
  });

  test('cut gate blocks undecided, moved, blocked, and non-OP P0 yellow; only the last known-issue decision can allow it', () => {
    root();
    const version = '9.9.9';
    const cut = () => cutChecklistGate(version, '2026-10-06T20:30:00.000Z', new Date('2026-10-06T21:00:00.000Z'));
    for (const id of ['NONE', 'MOVE', 'BLOCK', 'CLI', 'MK', 'LAST']) addItem(version, { id, title: id, priority: 'P0' });
    setItem(version, 'MOVE', { disposition: 'move' }, 'OP');
    setItem(version, 'BLOCK', { disposition: 'block' }, 'OP');
    setItem(version, 'CLI', { disposition: 'known-issue' }, 'cli');
    setItem(version, 'MK', { disposition: 'known-issue' }, 'MK');
    setItem(version, 'LAST', { disposition: 'known-issue' }, 'OP');
    setItem(version, 'LAST', { disposition: 'move' }, 'OP');
    setItem(version, 'LAST', { disposition: 'known-issue' }, 'cli');
    const raw = checklistGate(version);
    expect(cut()).toMatchObject({ ok: false, blocked: ['BLOCK', 'NONE', 'MOVE', 'CLI', 'MK', 'LAST'], knownIssues: [], moved: [], undecided: [], autoMoved: [] });
    expect(checklistGate(version)).toEqual(raw);
    setItem(version, 'LAST', { disposition: 'move' }, 'MK');
    setItem(version, 'LAST', { disposition: 'known-issue' }, 'OP');
    const allowed = cut();
    expect(allowed.blocked).toEqual(['BLOCK', 'NONE', 'MOVE', 'CLI', 'MK']);
    expect(allowed.knownIssues.map((item) => item.id)).toEqual(['LAST']);
    expect(allowed.ok).toBe(false);
  });

  test('cut gate preserves non-P0 autoMoved, undecided, moved and knownIssues decisions', () => {
    root();
    const version = '9.9.9';
    for (const id of ['AUTO', 'UNDECIDED', 'MOVE', 'KNOWN']) addItem(version, { id, title: id, priority: 'P1' });
    setItem(version, 'MOVE', { disposition: 'move' }, 'TC');
    setItem(version, 'KNOWN', { disposition: 'known-issue' }, 'MK');
    const raw = checklistGate(version);
    const before = cutChecklistGate(version, '2026-10-06T22:00:00.000Z', new Date('2026-10-06T21:00:00.000Z'));
    expect(before).toMatchObject({ undecided: ['AUTO', 'UNDECIDED'], moved: ['MOVE'], knownIssues: [{ id: 'KNOWN', title: 'KNOWN', evidence: '' }], autoMoved: [], ok: false });
    const after = cutChecklistGate(version, '2026-10-06T20:30:00.000Z', new Date('2026-10-06T21:00:00.000Z'));
    expect(after).toMatchObject({ undecided: [], moved: ['MOVE', 'AUTO', 'UNDECIDED'], knownIssues: [{ id: 'KNOWN', title: 'KNOWN', evidence: '' }], autoMoved: ['AUTO', 'UNDECIDED'], ok: true });
    expect(checklistGate(version)).toEqual(raw);
  });

  test('짝 판정 문면과 조건을 보존하고 짝 경고만으로 gate ok 를 바꾸지 않는다', () => {
    root();
    const valid = '짝: PWA ✅ · 데스크톱 ✅ · 폴드 ✅ · 아이폰 ✅ · 아이패드 ✅';
    expect(parityGap(undefined)).toBe('근거에 짝: 줄이 없다');
    expect(parityGap('짝: PWA ✅')).toBe('짝: 줄에 다섯 열(PWA · 데스크톱 · 폴드 · 아이폰 · 아이패드)이 다 없다');
    expect(parityGap('짝: PWA ⏳ · 데스크톱 ✅ · 폴드 ✅ · 아이폰 ✅ · 아이패드 ✅')).toBe('⏳ 에 (칸 …) 번호가 없다: PWA');
    expect(parityGap('짝: PWA ⏳ (칸 K2) · 데스크톱 ✅ · 폴드 ✅ · 아이폰 ✅ · 아이패드 ✅')).toBeNull();
    expect(parityGap(valid)).toBeNull();
    addItem('9.9.9', { id: 'K1', title: 'screen', kind: 'screen' });
    setItem('9.9.9', 'K1', { status: 'green' }, 'JUD-3'); // 출처: #134310 ② — green 씨앗은 판정자 by
    expect(checklistGate('9.9.9')).toMatchObject({ ok: true, parity: [{ id: 'K1', why: '근거에 짝: 줄이 없다' }] });
    setItem('9.9.9', 'K1', { evidence: valid }, 'TC');
    expect(checklistGate('9.9.9')).toMatchObject({ ok: true, parity: [] });
  });

  test('postpub P0 노랑은 컷을 막지 않고, kind 없는 동일 칸은 P0 막힘으로 돌아온다', () => {
    root();
    const version = '9.9.9';
    addItem(version, { id: 'POSTPUB-VERIFY', title: '발행 뒤 실측', kind: 'postpub', priority: 'P0', doneProof: { universe: 'ops-synthetic', command: 'eln sim run postpub' } });
    addItem(version, { id: 'READY', title: '발행 전 준비' });
    setItem(version, 'READY', { status: 'green' }, 'JUD-3'); // 출처: #134310 ② — green 씨앗은 판정자 by
    const logs: unknown[] = [];
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      if (category === 'release-loop.checklist' && event === 'gate-postpub-excluded') logs.push(data);
    });
    try {
      expect(listChecklist(version).items.find((item) => item.id === 'POSTPUB-VERIFY')?.kind).toBe('postpub');
      expect(cutChecklistGate(version, '2026-01-01T00:00:00Z', new Date('2026-01-02T00:00:00Z'))).toMatchObject({
        ok: true, postpub: ['POSTPUB-VERIFY'], red: [], undecided: [], blocked: [], moved: [], knownIssues: [], autoMoved: [], parity: [],
      });
      expect(logs).toContainEqual({ version, ids: ['POSTPUB-VERIFY'] });
      removeItem(version, 'POSTPUB-VERIFY', 'MK');
      addItem(version, { id: 'POSTPUB-VERIFY', title: '발행 뒤 실측', priority: 'P0' });
      expect(listChecklist(version).items.find((item) => item.id === 'POSTPUB-VERIFY')?.kind).toBeUndefined();
      expect(cutChecklistGate(version, '2026-01-01T00:00:00Z', new Date('2026-01-02T00:00:00Z'))).toMatchObject({
        ok: false, postpub: [], red: [], undecided: [], blocked: ['POSTPUB-VERIFY'], moved: [], knownIssues: [], autoMoved: [], parity: [],
      });
      expect(checklistGate(version)).toMatchObject({ ok: false, undecided: ['POSTPUB-VERIFY'], blocked: [], postpub: [] });
      expect(logs).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  test('postpub 상태·처분은 발행 전 다섯 분류에서 빠지고 마감 뒤 자동 이월도 안 된다; 일반·screen 칸은 유지된다', () => {
    root();
    const version = '9.9.9';
    for (const [id, status, disposition] of [
      ['POST-RED', 'red', undefined], ['POST-BLOCK', 'yellow', 'block'], ['POST-MOVE', 'yellow', 'move'],
      ['POST-ISSUE', 'yellow', 'known-issue'], ['POST-AUTO', 'yellow', undefined],
    ] as const) {
      addItem(version, { id, title: id, kind: 'postpub', priority: 'P1', doneProof: { universe: 'ops-synthetic', command: 'eln sim run postpub' } });
      if (status !== 'yellow' || disposition !== undefined) setItem(version, id, { status, disposition }, 'MK');
    }
    addItem(version, { id: 'NORMAL', title: 'ordinary', priority: 'P1' });
    addItem(version, { id: 'SCREEN', title: 'five surfaces', kind: 'screen' });
    setItem(version, 'SCREEN', { status: 'green' }, 'JUD-3'); // 출처: #134310 ② — green 씨앗은 판정자 by
    const gate = checklistGate(version);
    expect(gate).toMatchObject({
      ok: false, postpub: ['POST-RED', 'POST-BLOCK', 'POST-MOVE', 'POST-ISSUE', 'POST-AUTO'],
      red: [], blocked: [], moved: [], knownIssues: [], undecided: ['NORMAL'],
      parity: [{ id: 'SCREEN', why: '근거에 짝: 줄이 없다' }],
    });
    expect(cutChecklistGate(version, '2026-01-01T00:00:00Z', new Date('2026-01-02T00:00:00Z'))).toMatchObject({
      ok: true, postpub: gate.postpub, red: [], blocked: [], undecided: [], moved: ['NORMAL'], knownIssues: [], autoMoved: ['NORMAL'], parity: gate.parity,
    });
    expect(() => addItem(version, { id: 'INVALID', title: 'invalid', kind: 'bogus' as 'screen' })).toThrow('잘못된 종류: bogus');
    expect(() => setItem(version, 'SCREEN', { kind: 'bogus' as 'screen' }, 'MK')).toThrow('잘못된 종류: bogus');
    expect(listChecklist(version).items.find((item) => item.id === 'SCREEN')?.kind).toBe('screen');
  });

  test('kind 없는 칸과 screen 칸은 기존 red·undecided·blocked·moved·knownIssues·parity 판정을 유지한다', () => {
    root();
    const version = '9.9.9';
    for (const [id, status, disposition] of [
      ['RED', 'red', undefined], ['UNDECIDED', 'yellow', undefined], ['BLOCK', 'yellow', 'block'],
      ['MOVE', 'yellow', 'move'], ['ISSUE', 'yellow', 'known-issue'],
    ] as const) {
      addItem(version, { id, title: id });
      if (status !== 'yellow' || disposition !== undefined) setItem(version, id, { status, disposition, evidence: id }, 'MK');
    }
    addItem(version, { id: 'SCREEN', title: 'screen', kind: 'screen' });
    setItem(version, 'SCREEN', { status: 'green' }, 'JUD-3'); // 출처: #134310 ② — green 씨앗은 판정자 by
    expect(checklistGate(version)).toMatchObject({
      ok: false, postpub: [], red: ['RED'], undecided: ['UNDECIDED'], blocked: ['BLOCK'], moved: ['MOVE'],
      knownIssues: [{ id: 'ISSUE', title: 'ISSUE', evidence: 'ISSUE' }], parity: [{ id: 'SCREEN', why: '근거에 짝: 줄이 없다' }],
    });
  });

  test('입력 오류 여덟 곳은 문구를 보존하고 이미/없는 칸에만 hint를 제공한다', () => {
    root();
    const expectInputError = (run: () => unknown, message: string, hint?: string) => {
      let caught: unknown;
      try { run(); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(CliUserError);
      expect((caught as CliUserError).message).toBe(message);
      expect((caught as CliUserError).hint).toBe(hint);
    };
    expectInputError(() => listChecklist('bad'), '체크리스트 판이 아니다: bad');
    expectInputError(() => addItem('9.9.9', { id: ' ', title: 'title' }), '칸 id 가 비었다');
    expectInputError(() => addItem('9.9.9', { id: 'K1', title: ' ' }), '칸 제목이 비었다');
    addItem('9.9.9', { id: 'K1', title: 'first' });
    expectInputError(() => addItem('9.9.9', { id: 'K1', title: 'again' }), '이미 있는 칸: K1', 'set <id> 로 고친다');
    expectInputError(() => setItem('9.9.9', 'absent', { status: 'red' }, 'T'), '없는 칸: absent', 'list 로 칸 목록을 본다');
    expectInputError(() => setItem('9.9.9', 'K1', { status: 'invalid' as 'red' }, 'T'), '잘못된 상태: invalid');
    expectInputError(() => setItem('9.9.9', 'K1', { disposition: 'invalid' as 'move' }, 'T'), '잘못된 처분: invalid');
    expectInputError(() => removeItem('9.9.9', 'absent', 'T'), '없는 칸: absent', 'list 로 칸 목록을 본다');
    expect(listChecklist('9.9.9').items.map((item) => item.id)).toEqual(['K1']);
  });

  test('로드맵 씨앗은 완료 증명이 없는 새 칸을 거부하고 기존 칸의 판정을 보존한다', () => {
    root();
    const version = '0.2.5';
    addItem(version, { id: 'K4', title: 'Existing card' });
    setItem(version, 'K4', { status: 'green', evidence: '#99999' }, 'JUD-3');
    const before = listChecklist(version);
    expect(seedFromRoadmap(version, '| K4 | 변경된 제목 | 🔴 대기 |')).toEqual(before);

    const markdown = readFileSync(join(import.meta.dir, '..', '..', 'docs/ROADMAP-releases-0.2.5-and-0.2.6-2026-09-29.md'), 'utf8');
    expect(() => seedFromRoadmap(version, markdown)).toThrow('완료 증명(doneProof');
    expect(listChecklist(version)).toEqual(before);
  });

  test('동시 CLI 작성자가 각자 읽기·수정·쓰기를 원자화해 변경과 history를 모두 보존한다', async () => {
    const dir = root();
    const script = `import { setElanousConfigDir } from './src/elanous-config-dir.ts'; import { addItem } from './src/release-loop/checklist.ts'; setElanousConfigDir(process.argv[1]); for (let n = 0; n < 12; n++) addItem('9.9.9', { id: process.argv[2] + n, title: 'parallel' });`;
    const children = ['A', 'B', 'C', 'D'].map((actor) => Bun.spawn(['bun', '-e', script, dir, actor], { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(children.map(async (child) => ({ exit: await child.exited, stderr: await new Response(child.stderr).text() })));
    expect(results).toEqual(Array.from({ length: 4 }, () => ({ exit: 0, stderr: '' })));
    const data = listChecklist('9.9.9');
    expect(data.items.map((item) => item.id).sort()).toEqual(['A', 'B', 'C', 'D'].flatMap((actor) => Array.from({ length: 12 }, (_, n) => `${actor}${n}`)).sort());
    expect(data.history.map((entry) => entry.id).sort()).toEqual(data.items.map((item) => item.id).sort());
    expect(statSync(join(dir, 'release/features.sqlite')).mode & 0o777).toBe(0o600);
  }, 15_000);

  test('옛 JSON을 수입한 판은 다른 프로세스의 BEGIN IMMEDIATE 동안에도 listChecklist가 잠금 해제 전 스냅샷을 준다', async () => {
    const dir = root();
    const version = '9.9.9';
    const path = join(dir, 'release', version);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'checklist.json'), JSON.stringify({ version, released: '', dev: devVersion(), items: [
      { id: 'K1', title: '수입한 칸', status: 'yellow', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' },
    ], history: [] }));
    expect(listChecklist(version).items[0]?.title).toBe('수입한 칸');
    const lockScript = `import { Database } from 'bun:sqlite'; import { join } from 'node:path'; const db = new Database(join(process.argv[1], 'release/features.sqlite')); db.exec('BEGIN IMMEDIATE'); db.query('UPDATE assignments SET status = ? WHERE feature_id = ? AND version = ?').run('red', 'K1', '9.9.9'); process.stdout.write('locked\\n'); setInterval(() => {}, 1000);`;
    const holder = Bun.spawn(['bun', '-e', lockScript, dir], { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' });
    try {
      const reader = holder.stdout.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value).trim()).toBe('locked');
      reader.releaseLock();
      const snapshot = listChecklist(version);
      expect(holder.exitCode).toBeNull();
      expect(snapshot.items).toMatchObject([{ id: 'K1', status: 'yellow', title: '수입한 칸' }]);
    } finally { holder.kill(); await holder.exited; }
    expect(listChecklist(version).items[0]?.status).toBe('yellow');
  }, 8000);

  test('살아 있는 작성자의 잠금이 같은 판의 addItem을 막고 종료 뒤 해제된다', async () => {
    const dir = root();
    const cwd = join(import.meta.dir, '..', '..');
    const lockScript = `import { Database } from 'bun:sqlite'; import { join } from 'node:path'; const db = new Database(join(process.argv[1], 'release/features.sqlite'), { create: true }); db.exec('BEGIN IMMEDIATE'); process.stdout.write('locked\\n'); setInterval(() => { if (!db.inTransaction) throw new Error('lock lost'); }, 1000);`;
    const writeScript = `import { setElanousConfigDir } from './src/elanous-config-dir.ts'; import { addItem } from './src/release-loop/checklist.ts'; setElanousConfigDir(process.argv[1]); addItem('9.9.9', { id: 'K1', title: 'recover' }); process.stdout.write('written\\n');`;
    listChecklist('9.9.9'); // Initialize the WAL database before the competing writer holds its transaction.
    const holder = Bun.spawn(['bun', '-e', lockScript, dir], { cwd, stdout: 'pipe', stderr: 'pipe' });
    let writer: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const reader = holder.stdout.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value).trim()).toBe('locked');
      reader.releaseLock();
      expect(holder.exitCode).toBeNull();
      writer = Bun.spawn(['bun', '-e', writeScript, dir], { cwd, stdout: 'pipe', stderr: 'pipe' });
      const whileLocked = await Promise.race([writer.exited.then((code) => `exited ${code}`), Bun.sleep(500).then(() => 'waiting')]);
      expect(whileLocked).toBe('waiting');
      expect(listChecklist('9.9.9').items).toEqual([]);
      holder.kill();
      await holder.exited;
      expect(await Promise.race([writer.exited, Bun.sleep(4000).then(() => -1)])).toBe(0);
      expect(writer.stdout instanceof ReadableStream ? await new Response(writer.stdout).text() : '').toBe('written\n');
      expect(listChecklist('9.9.9').items.map((item) => item.id)).toEqual(['K1']);
      expect(listChecklist('9.9.9').history).toHaveLength(1);
    } finally {
      holder.kill();
      await holder.exited;
      if (writer) { writer.kill(); await writer.exited; }
    }
  }, 8000);

  test('집계는 전달된 스냅샷만 사용하고 이후 갱신의 수치를 섞지 않는다', () => {
    root();
    addItem('9.9.9', { id: 'K1', title: '처음' });
    const snapshot = listChecklist('9.9.9');
    setItem('9.9.9', 'K1', { status: 'red' }, 'T');
    expect(summarizeChecklist(snapshot)).toMatchObject({ yellow: 1, red: 0, blocked: [] });
    expect(summarize('9.9.9')).toMatchObject({ yellow: 0, red: 1, blocked: ['K1'] });
  });

  test('옛 담당자 이름도 재검증 없이 독립적으로 집계한다', () => {
    const dir = root();
    const version = '9.9.9';
    mkdirSync(join(dir, 'release', version), { recursive: true });
    writeFileSync(join(dir, 'release', version, 'checklist.json'), JSON.stringify({ version, released: '', dev: devVersion(), items:
      ['toString', '__proto__', 'constructor'].map((name) => ({ id: name, title: name, owner: name, status: 'yellow', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' })), history: [] }));
    const counts = summarize(version).byOwner;
    expect(Object.getPrototypeOf(counts)).toBeNull();
    expect(counts['toString']).toBe(1);
    expect(counts['__proto__']).toBe(1);
    expect(counts['constructor']).toBe(1);
    expect(JSON.parse(JSON.stringify(counts))).toEqual(JSON.parse('{"toString":1,"__proto__":1,"constructor":1}'));
  });

  test('새 owner 문법만 검사하고 잘못된 add/set 은 원장을 바꾸지 않으며 옛 owner 는 증거 갱신 때 보존한다', () => {
    const dir = root();
    expect(parseOwner('TC')).toEqual({ seat: 'TC' });
    expect(parseOwner('TC/rel')).toEqual({ seat: 'TC', sub: 'rel' });
    expect(parseOwner('ABCDEFGH/' + 'a'.repeat(32))).toEqual({ seat: 'ABCDEFGH', sub: 'a'.repeat(32) });
    for (const invalid of ['tc/Rel', 'TC/', 'T', 'ABCDEFGHI', 'TC/Rel', 'TC/' + 'a'.repeat(33), 'TC\n', 'TC/rel\n']) {
      expect(() => parseOwner(invalid)).toThrow(CliUserError);
      expect(() => addItem('9.9.9', { id: invalid, title: 'bad', owner: invalid })).toThrow(CliUserError);
    }
    expect(listChecklist('9.9.9').items).toEqual([]);
    addItem('9.9.9', { id: 'K1', title: 'valid', owner: 'TC/rel' });
    expect(listChecklist('9.9.9').items[0]?.owner).toBe('TC/rel');
    const before = listChecklist('9.9.9');
    expect(() => setItem('9.9.9', 'K1', { owner: 'TC/' }, 'TC')).toThrow(CliUserError);
    expect(listChecklist('9.9.9')).toEqual(before);
    expect(() => setItem('9.9.9', 'K1', { owner: 'TC/docs', evidence: 'ignored' }, 'TC')).toThrow('지금 주인: TC/rel — --force 로만 바꾼다');
    expect(listChecklist('9.9.9')).toEqual(before);
    mkdirSync(join(dir, 'release', '8.8.8'), { recursive: true });
    writeFileSync(join(dir, 'release', '8.8.8', 'checklist.json'), JSON.stringify({ version: '8.8.8', released: '', dev: devVersion(), items: [
      { id: 'OLD', title: 'legacy', status: 'yellow', owner: 'TC·UX', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'T' },
    ], history: [] }));
    setItem('8.8.8', 'OLD', { evidence: 'verified' }, 'TC');
    expect(listChecklist('8.8.8').items[0]).toMatchObject({ owner: 'TC·UX', evidence: 'verified' });
  });

  test('declared seat addresses work for set, claim, and owner filters while free-form names fail closed', async () => {
    const dir = root();
    const seatState = join(dir, 'seat-state');
    mkdirSync(seatState, { recursive: true });
    const registryPath = join(seatState, 'seat-registry.json');
    const registry = JSON.stringify({ version: 1, seats: [
      { address: 'R-PRUNE', host: 'mshq', wake: 'none', replyBody: 'agent', optIn: false },
    ] });
    writeFileSync(registryPath, registry);
    expect(parseOwner('R-PRUNE')).toEqual({ seat: 'R-PRUNE' });
    rmSync(registryPath);
    expect(() => parseOwner('R-PRUNE')).toThrow(CliUserError);
    writeFileSync(registryPath, registry);
    const version = '9.9.9';
    const seats = ['R-OAUTH', 'Q-1', 'R-PRUNE', 'WIN-AZ'];
    for (const seat of seats) {
      const setId = `SET-${seat}`;
      addItem(version, { id: setId, title: 'declared seat owner' });
      setItem(version, setId, { owner: seat }, 'OP');
      expect(listChecklist(version).items.find((item) => item.id === setId)?.owner).toBe(seat);
      expect(ownerMatches(seat, seat)).toBe(true);

      setItem(version, setId, { status: 'done' }, 'OP');
      const claimId = `CLAIM-${seat}`;
      addItem(version, { id: claimId, title: 'declared seat claim', owner: `${seat}/rel` });
      claimItem(version, claimId, seat, { actor: seat });
      expect(listChecklist(version).items.find((item) => item.id === claimId)?.owner).toBe(seat);
      expect(ownerMatches(`${seat}/rel`, seat)).toBe(true);
    }

    expect(() => parseOwner('foo bar')).toThrow(CliUserError);
    expect(() => parseOwner('R-NOT-REGISTERED')).toThrow(CliUserError);
    expect(() => addItem(version, { id: 'INVALID', title: 'free-form owner', owner: 'foo bar' })).toThrow(CliUserError);
    expect(() => addItem(version, { id: 'UNDECLARED', title: 'undeclared owner', owner: 'R-NOT-REGISTERED' })).toThrow(CliUserError);
    expect(() => claimItem(version, 'CLAIM-R-OAUTH', 'foo bar', { actor: 'R-OAUTH' })).toThrow(CliUserError);
    expect(ownerMatches('foo bar', 'TC')).toBe(false);
    expect(ownerMatches('R-NOT-REGISTERED', 'TC')).toBe(false);
    expect(ownerMatches('TC', 'foo bar')).toBe(false);
    expect(listChecklist(version).items.some((item) => ['INVALID', 'UNDECLARED'].includes(item.id))).toBe(false);

    addItem(version, { id: 'FILTER-OTHER', title: 'unrelated owner', owner: 'OP' });
    const previousNexusUrl = process.env.ELANOUS_NEXUS_URL;
    const previousNexusTokenFile = process.env.ELANOUS_NEXUS_TOKEN_FILE;
    delete process.env.ELANOUS_NEXUS_URL;
    delete process.env.ELANOUS_NEXUS_TOKEN_FILE;
    try {
      for (const seat of seats) {
        const chunks: string[] = [];
        const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
        try {
          const program = new Command();
          registerReleaseChecklistReadCommands(program);
          await program.parseAsync(['release', 'checklist', '--version', version, 'list', '--owner', seat, '--json'], { from: 'user' });
          const result = JSON.parse(chunks.join('')) as { items: Array<{ id: string }> };
          expect(result.items.map(({ id }) => id)).toEqual([`SET-${seat}`, `CLAIM-${seat}`]);
        } finally { output.mockRestore(); }
      }
    } finally {
      if (previousNexusUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = previousNexusUrl;
      if (previousNexusTokenFile === undefined) delete process.env.ELANOUS_NEXUS_TOKEN_FILE; else process.env.ELANOUS_NEXUS_TOKEN_FILE = previousNexusTokenFile;
    }
  });

  test('옛 잘못된 owner 는 원문 byOwner 에만 남고 자리별 집계·필터에는 들어가지 않는다', () => {
    const dir = root();
    const version = '8.8.8';
    mkdirSync(join(dir, 'release', version), { recursive: true });
    const owners = ['TC', 'TC/rel', 'TC/', 'TC/rel/extra', 'TC\n', 'TC·UX'];
    writeFileSync(join(dir, 'release', version, 'checklist.json'), JSON.stringify({ version, released: '', dev: devVersion(), items:
      owners.map((owner, i) => ({ id: `K${i}`, title: owner, owner, status: 'yellow', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' })), history: [] }));
    const snapshot = listChecklist(version);
    expect(snapshot.items.map((item) => item.owner)).toEqual(owners);
    expect(summarizeChecklist(snapshot).byOwner).toEqual(Object.fromEntries(owners.map((owner) => [owner, 1])));
    expect(summarizeChecklist(snapshot).bySeat).toEqual({ TC: 2 });
    expect(snapshot.items.filter((item) => ownerMatches(item.owner, 'TC')).map((item) => item.id)).toEqual(['K0', 'K1']);
    expect(snapshot.items.filter((item) => ownerMatches(item.owner, 'TC/rel')).map((item) => item.id)).toEqual(['K1']);
  });

  test('CHECKLIST-FORCE-CLAIM-UNPARSEABLE-OWNER: signed force repairs legacy owner and preserves audit', () => {
    const dir = root();
    const version = '8.8.8';
    const legacyOwner = 'TC·UX';
    mkdirSync(join(dir, 'release', version), { recursive: true });
    writeFileSync(join(dir, 'release', version, 'checklist.json'), JSON.stringify({
      version, released: '', dev: devVersion(), items: [
        { id: 'LEGACY', title: 'legacy owner', status: 'yellow', owner: legacyOwner,
          updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'OP' },
      ], history: [],
    }));
    const before = listChecklist(version);
    const track = process.env.ELANOUS_TRACK;
    try {
      process.env.ELANOUS_TRACK = 'TC';
      expect(() => claimItem(version, 'LEGACY', 'TC', { force: true, actor: 'OP', reason: 'spoofed actor' })).toThrow(/OP/);
      expect(listChecklist(version)).toEqual(before);
      process.env.ELANOUS_TRACK = 'OP';
      expect(() => claimItem(version, 'LEGACY', 'TC')).toThrow(/잘못된 담당/);
      expect(() => claimItem(version, 'LEGACY', 'TC', { force: true, reason: ' ' })).toThrow(/--reason/);
      expect(() => claimItem(version, 'LEGACY', 'TC/', { force: true, reason: 'invalid destination' })).toThrow(/잘못된 담당/);
      expect(listChecklist(version)).toEqual(before);
      claimItem(version, 'LEGACY', 'TC', { force: true, reason: '  OP approved legacy repair  ' });
      const repaired = listChecklist(version);
      expect(repaired.items[0]).toMatchObject({ owner: 'TC', updatedBy: 'OP' });
      expect(repaired.history.at(-1)).toMatchObject({ id: 'LEGACY', field: 'claim', from: legacyOwner,
        to: 'TC', by: 'OP', force: true, reason: 'OP approved legacy repair' });
      setItem(version, 'LEGACY', { evidence: 'audit round trip' }, 'TC');
      expect(listChecklist(version).history.find((entry) => entry.field === 'claim')).toMatchObject({
        from: legacyOwner, to: 'TC', by: 'OP', force: true, reason: 'OP approved legacy repair',
      });
    } finally {
      if (track === undefined) delete process.env.ELANOUS_TRACK;
      else process.env.ELANOUS_TRACK = track;
    }
  });

  test('claim 은 무주인·상위 자리만 양도하고 타인 거부는 원자적이며 강제는 이력과 관측에 남긴다', () => {
    root();
    const version = '9.9.9';
    addItem(version, { id: 'A', title: 'parent', owner: 'TC' });
    addItem(version, { id: 'B', title: 'sibling', owner: 'TC/rel' });
    addItem(version, { id: 'C', title: 'other', owner: 'MK' });
    addItem(version, { id: 'D', title: 'unassigned' });
    const logs: unknown[] = [];
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      if (category === 'release-loop.checklist' && event === 'claim') logs.push(data);
    });
    try {
      claimItem(version, 'A', 'TC/rel', { actor: 'TC' });
      expect(listChecklist(version).history.at(-1)).toMatchObject({ field: 'claim', from: 'TC', to: 'TC/rel' });
      const same = listChecklist(version);
      claimItem(version, 'A', 'TC/rel', { actor: 'TC' });
      // CELL-CLAIM-BLOCKS-FLEET-PICK C1: renewing a claim refreshes its timestamp without changing ownership
      const after = listChecklist(version);
      expect(after.items.find(item => item.id === 'A')).toMatchObject({ owner: 'TC/rel', claimedBy: 'TC/rel', claimedAt: after.history.at(-1)!.at });
      expect(after.items.map(({ claimedAt, ...rest }) => rest)).toEqual(same.items.map(({ claimedAt, ...rest }) => rest));
      expect(after.history.length).toBe(same.history.length + 1);
      expect(after.history.at(-1)).toMatchObject({ field: 'claim', by: 'TC/rel', from: 'TC/rel', to: 'TC/rel' });
      for (const [id, by, current] of [['B', 'TC/docs', 'TC/rel'], ['C', 'TC/rel', 'MK'], ['A', 'TC', 'TC/rel']] as const) {
        const previous = listChecklist(version);
        expect(() => claimItem(version, id, by, { actor: 'UX' })).toThrow(/칸 주인 또는 OP만 claim/);
        expect(listChecklist(version)).toEqual(previous);
      }
      const previousTrack = process.env.ELANOUS_TRACK;
      let forced: ReturnType<typeof claimItem>;
      try {
        process.env.ELANOUS_TRACK = 'OP';
        forced = claimItem(version, 'C', 'TC/rel', { force: true, actor: 'OP', reason: 'authorized test transfer' });
      } finally {
        if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
      }
      expect(forced.history.at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/rel', force: true });
      expect(listChecklist(version).items.find((item) => item.id === 'C')?.owner).toBe('TC/rel');
      expect(listChecklist(version).history.at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/rel', force: true });
      const afterSet = setItem(version, 'C', { evidence: 'verified' }, 'TC');
      expect(afterSet.history.find((entry) => entry.id === 'C' && entry.field === 'claim')).toMatchObject({ to: 'TC/rel', force: true });
      const afterAdd = addItem(version, { id: 'E', title: 'later' });
      expect(afterAdd.history.find((entry) => entry.id === 'C' && entry.field === 'claim')).toMatchObject({ to: 'TC/rel', force: true });
      removeItem(version, 'E', 'TC');
      expect(() => claimItem(version, 'D', 'UX', { actor: 'UX' })).toThrow(/칸 주인 또는 OP만 claim/);
      const previousTrackForUnassigned = process.env.ELANOUS_TRACK;
      try {
        process.env.ELANOUS_TRACK = 'OP';
        claimItem(version, 'D', 'UX', { actor: 'OP' });
      } finally {
        if (previousTrackForUnassigned === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrackForUnassigned;
      }
      expect(listChecklist(version).items.find((item) => item.id === 'D')?.owner).toBe('UX');
      expect(listChecklist(version).history.at(-1)).toMatchObject({ field: 'claim', from: null, to: 'UX' });
      expect(summarize(version)).toMatchObject({ byOwner: { 'TC/rel': 3, UX: 1 }, bySeat: { TC: 3, UX: 1 } });
      expect(logs).toContainEqual({ version, id: 'A', from: 'TC', to: 'TC/rel', force: false, outcome: 'claimed' });
      expect(logs).toContainEqual({ version, id: 'A', from: 'TC/rel', to: 'TC/rel', force: false, outcome: 'same' });
      expect(logs).toContainEqual({ version, id: 'B', from: 'TC/rel', to: 'TC/docs', force: false, outcome: 'refused' });
      expect(logs).toContainEqual({ version, id: 'C', from: 'MK', to: 'TC/rel', force: true, outcome: 'claimed' });
    } finally { spy.mockRestore(); }
  });

  test('추가·변경별 역사·삭제, 0600 교체와 공개/개발판 스냅샷', () => {
    const dir = root();
    for (const v of ['0.2.4', '0.10.0', '0.3.0']) {
      mkdirSync(join(dir, 'release', v), { recursive: true });
      writeFileSync(join(dir, 'release', v, 'release.json'), JSON.stringify({ version: v, publishedAt: 'now' }));
    }
    expect(listChecklist('9.9.9').released).toBe('0.10.0');
    const seen: unknown[] = [];
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data) => { if (category === 'release-loop.checklist' && event === 'change') seen.push(data); });
    try {
      addItem('9.9.9', { id: 'K1', title: '첫 칸', owner: 'TC' });
      expect(() => addItem('9.9.9', { id: 'K1', title: '중복' })).toThrow('이미 있는 칸');
      setItem('9.9.9', 'K1', { status: 'red', evidence: 'issue' }, 'T');
      expect(summarize('9.9.9')).toEqual({ green: 0, yellow: 0, red: 1, done: 0, blocked: ['K1'], byOwner: { TC: 1 }, bySeat: { TC: 1 } });
      const data = listChecklist('9.9.9');
      expect(data).toMatchObject({ released: '0.10.0', dev: devVersion() });
      expect(data.history.map((h) => h.field)).toEqual(['add', 'evidence', 'status']);
      expect(data.history.every((h) => h.released === '0.10.0' && h.dev === devVersion())).toBe(true);
      expect(data.history.every((h) => !Object.hasOwn(h, 'generation'))).toBe(true);
      mkdirSync(join(dir, 'release/1.0.0'), { recursive: true });
      writeFileSync(join(dir, 'release/1.0.0/release.json'), JSON.stringify({ version: '1.0.0', publishedAt: 'now' }));
      expect(listChecklist('9.9.9').released).toBe('1.0.0');
      expect(listChecklist('9.9.9').history[0]?.released).toBe('0.10.0');
      expect(seen).toContainEqual({ version: '9.9.9', id: 'K1', field: 'status', from: 'yellow', to: 'red', by: 'T' });
      expect(statSync(join(dir, 'release/features.sqlite')).mode & 0o777).toBe(0o600);
      removeItem('9.9.9', 'K1', 'TC');
      expect(listChecklist('9.9.9').history.at(-1)).toMatchObject({ id: 'K1', field: 'remove', by: 'TC', released: '1.0.0', dev: devVersion() });
      expect(listChecklist('9.9.9').items).toEqual([]);
    } finally { spy.mockRestore(); }
  });
});

// DOC-REFS(10-07): 설치본 트리에는 docs/ 가 없다 — 저장소 안에서 부른 설치본도 저장소 문서를 인용한다.
test('normalizeRefs finds a document in any root, and refRoots adds the git root of the working directory', () => {
  const install = mkdtempSync(join(tmpdir(), 'refs-install-'));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'refs-repo-')));
  try {
    mkdirSync(join(repo, 'docs', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'RFC-x.md'), '# x\n');
    expect(() => normalizeRefs(['docs/RFC-x.md#A5'], [install])).toThrow('없는 문서');
    expect(normalizeRefs(['docs/RFC-x.md#A5'], [install, repo])).toEqual(['docs/RFC-x.md#A5']);
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
    expect(refRoots(join(repo, 'docs', 'sub'))).toContain(repo);
    expect(refRoots(install).length).toBe(1);
  } finally { rmSync(install, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); }
});

describe('OP-STALL-P0-HOURLY: stalled P0 head mails OP once', () => {
  const cells = [
    { id: 'P0-CELL', title: 'p0 cell', status: 'yellow', owner: 'MK', priority: 'P0', updatedAt: '2026-11-20T00:00:00.000Z', updatedBy: 'OP' },
    { id: 'P1-CELL', title: 'p1 cell', status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: '2026-11-20T00:00:00.000Z', updatedBy: 'OP' },
  ] as const;
  const firstHead = { head: 'aaaaaaaaaaaa1111111111111111111111111111', branch: 'mk/p0-cell', lastChangedAt: '2026-11-20T01:00:00.000Z' };
  function harness() {
    const dir = root();
    const store = new MsgStore(join(dir, 'msg', 'messages.db'));
    const statePath = join(dir, 'release', '9.9.9', 'p0-stall-alerts.json');
    const tick = (heads: Record<string, typeof firstHead>, now: string) =>
      postP0StallAlerts({ version: '9.9.9', items: cells, heads, now: new Date(now) }, { statePath, store });
    const mails = () => store.list('DSP', 0, 100, { includeAcked: true }); // COS-LOOP-V4 PR-3: RLA's stall goes to the reassignment owner (DSP)
    return { store, statePath, tick, mails };
  }

  test('61 min unchanged → exactly one OP mail with cell, owner, sha12 and ISO time; next tick does not repeat', () => {
    const { store, tick, mails } = harness();
    try {
      const first = tick({ 'P0-CELL': firstHead }, '2026-11-20T02:01:00.000Z');
      expect(first.alerts.map((alert) => alert.id)).toEqual(['P0-CELL']);
      expect(mails().length).toBe(1);
      expect(mails()[0]!.from).toBe('RLA');
      expect(mails()[0]!.kind).toBe('alert');
      expect(mails()[0]!.body).toBe('정체 P0 · 칸 P0-CELL · 주인 MK · head aaaaaaaaaaaa · 가지 mk/p0-cell · 마지막 변화 2026-11-20T01:00:00.000Z · 61분 무변화 → DSP 재배정 판단');
      const second = tick({ 'P0-CELL': firstHead }, '2026-11-20T02:16:00.000Z');
      expect(second.alerts).toEqual([]);
      expect(mails().length).toBe(1);
    } finally { store.close(); }
  });

  test('head change clears the alert; 61 more unchanged minutes alert once again', () => {
    const { store, tick, mails } = harness();
    try {
      tick({ 'P0-CELL': firstHead }, '2026-11-20T02:01:00.000Z');
      const moved = { head: 'bbbbbbbbbbbb2222222222222222222222222222', branch: 'mk/p0-cell', lastChangedAt: '2026-11-20T02:10:00.000Z' };
      const recovered = tick({ 'P0-CELL': moved }, '2026-11-20T02:11:00.000Z');
      expect(recovered.cleared).toEqual(['P0-CELL']);
      expect(recovered.alerted).toEqual({});
      expect(mails().length).toBe(1);
      const again = tick({ 'P0-CELL': moved }, '2026-11-20T03:11:00.000Z');
      expect(again.alerts.map((alert) => alert.head12)).toEqual(['bbbbbbbbbbbb']);
      expect(mails().length).toBe(2);
      expect(mails()[1]!.body).toBe('정체 P0 · 칸 P0-CELL · 주인 MK · head bbbbbbbbbbbb · 가지 mk/p0-cell · 마지막 변화 2026-11-20T02:10:00.000Z · 61분 무변화 → DSP 재배정 판단');
    } finally { store.close(); }
  });

  test('non-P0 unchanged 120 min and P0 unchanged 59 min → no mail', () => {
    const { store, tick, mails } = harness();
    try {
      const p1 = tick({ 'P1-CELL': { head: 'cccccccccccc3333333333333333333333333333', branch: 'tc/p1-cell', lastChangedAt: '2026-11-20T01:00:00.000Z' } }, '2026-11-20T03:00:00.000Z');
      expect(p1.alerts).toEqual([]);
      const young = tick({ 'P0-CELL': firstHead }, '2026-11-20T01:59:00.000Z');
      expect(young.alerts).toEqual([]);
      expect(mails().length).toBe(0);
    } finally { store.close(); }
  });

  test('a lost alert state file does not post the same stall twice', () => {
    const { store, statePath, tick, mails } = harness();
    try {
      tick({ 'P0-CELL': firstHead }, '2026-11-20T02:01:00.000Z');
      rmSync(statePath);
      tick({ 'P0-CELL': firstHead }, '2026-11-20T02:16:00.000Z');
      expect(mails().length).toBe(1);
    } finally { store.close(); }
  });
});

// CHECKLIST-OWNER-HAND-SEATS (TRACE-OP-RESOURCE-OPTIMIZATION-1125 §6-2): a hand seat in a v2 seat registry owns a cell,
// and seat assign records actor ⊕ reason when it moves an owner. Literal expectations.
test('CHECKLIST-OWNER-HAND-SEATS: a v2-registered hand seat is a valid owner · assignItem moves the owner with actor and reason', () => {
  const dir = root();
  const seatState = join(dir, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const registryPath = join(seatState, 'seat-registry.json');
  writeFileSync(registryPath, JSON.stringify({ version: 2, seats: [
    { address: 'HAND-ELN-V2X', host: 'mshq', runtime: 'eln', delivery: 'queue', replyBody: 'agent', optIn: true },
  ] }));
  expect(parseOwner('HAND-ELN-V2X')).toEqual({ seat: 'HAND-ELN-V2X' });
  addItem('9.9.9', { id: 'ASSIGN-1', title: 'assign me', owner: 'TC' });
  const moved = assignItem('9.9.9', 'ASSIGN-1', 'HAND-ELN-V2X', { actor: 'OP', reason: 'idle hand × open cell' });
  expect(moved.from).toBe('TC');
  expect(moved.outcome).toBe('assigned');
  expect(listChecklist('9.9.9').items.find((item) => item.id === 'ASSIGN-1')?.owner).toBe('HAND-ELN-V2X');
  const claim = listChecklist('9.9.9').history.filter((row) => row.id === 'ASSIGN-1' && row.field === 'claim').at(-1);
  expect(claim?.by).toBe('OP');
  expect(claim?.from).toBe('TC');
  expect(claim?.to).toBe('HAND-ELN-V2X');
  expect(claim?.reason).toBe('idle hand × open cell');
  expect(assignItem('9.9.9', 'ASSIGN-1', 'HAND-ELN-V2X', { actor: 'OP', reason: 'again' }).outcome).toBe('same');
  rmSync(registryPath);
  expect(() => parseOwner('HAND-ELN-V2X')).toThrow(CliUserError);
  expect(() => assignItem('9.9.9', 'ASSIGN-1', 'HAND-ELN-V2X', { actor: 'OP', reason: 'gone' })).toThrow(CliUserError);
});

test('RELEASE-ROLLOVER-DUP-ID merges once, including separately appended evidence', async () => {
  root();
  const from = '9.9.1', to = '9.9.2', id = 'LAND-REPAIR-46951';
  addItem(from, { id, title: 'old', priority: 'P0' });
  addItem(to, { id, title: 'next', priority: 'P2' }, { allowDuplicateId: true });
  setItem(from, id, { evidence: 'old' }, 'OP');
  setItem(to, id, { evidence: 'next' }, 'OP');
  features.evidenceAdd(id, from, 'shared', 'OP');
  features.evidenceAdd(id, to, 'shared', 'TC');
  features.evidenceAdd(id, from, 'source ref', 'UX');
  expect(rolloverAtCutBoard({ from, to })).toMatchObject({ moved: [], skippedAlreadyInTarget: [id], remainingEligibleInSource: 0 });
  expect(rolloverAtCutBoard({ from, to }).skippedAlreadyInTarget).toEqual([]);
  const board = listChecklist(to);
  expect(board.items[0]).toMatchObject({ title: 'next', priority: 'P0', evidence: 'next\nshared\nold\nsource ref' });
  expect(features.details(id)?.evidence.map(row => [row.version, row.ref, row.by])).toContainEqual([to, 'source ref', 'UX']);
  expect(board.history.filter(row => row.field === 'rollover.merge')).toHaveLength(1);
});

test('contract write stores the single proof-row folder on add and set', () => {
  root();
  const proof = { kind: 'sim' as const, ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' as const };
  const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'graph', status: 'exists' },
    core: [{ id: 'C1', claim: 'the cell is checked', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'a duplicate arrives', expect: 'fixed', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'a cell is written', proof }] };
  addItem('9.9.9', { id: 'ADDRESS-ONE', title: 'address', contract });
  expect(listChecklist('9.9.9').items[0]?.contract?.sim?.device).toBe('supervisors');
  setItem('9.9.9', 'ADDRESS-ONE', { contract }, 'test');
  expect(listChecklist('9.9.9').items[0]?.contract?.sim?.device).toBe('supervisors');
  const conflict = { ...contract, edges: [{ ...contract.edges[0]!, proof: { ...proof, ref: 'graph/ANOTHER' } }] };
  expect(() => setItem('9.9.9', 'ADDRESS-ONE', { contract: conflict }, 'test')).toThrow('The proof rows name different scene folders.');
  expect(listChecklist('9.9.9').items[0]?.contract?.sim?.device).toBe('supervisors');
});

test('conflicting proof folders are refused before scene name repair can hide them', () => {
  root();
  const id = 'REPAIR-48544';
  const p = { kind: 'sim' as const, ref: `supervisors/${id}`, status: 'new' as const };
  const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'folder conflict must not be hidden', security4: 'none', proof: p }],
    edges: [{ id: 'E1', case: 'another folder names the same cell', expect: 'fixed', proof: { ...p, ref: `graph/${id}` } }],
    universe: [{ id: 'U1', universe: 'test', event: 'write conflicting folders', proof: p }] };
  expect(() => addItem('9.9.9', { id, title: 'Folder conflict', contract })).toThrow('The proof rows name different scene folders.');
  expect(listChecklist('9.9.9').items).toHaveLength(0);
});
