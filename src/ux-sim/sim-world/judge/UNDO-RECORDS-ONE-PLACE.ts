import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { parseChainPolicy, resolveSets } from '../../../../scripts/hq-backup-chain.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { currentHashes, readUndoStore, rowTextHash, undoStoreRoot } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import { liveOrderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { liveUndoReviewContext } from '../../../kit/requirement-judge/undo-row-review.js';
import { liveRemeasureStale } from '../../../kit/undo-records/remeasure-live.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-RECORDS-ONE-PLACE', title: 'Undo records have one place',
  async run(ctx) {
    const previousConfig = getElanousConfigDirOverride(), previousTest = getTestStateRoot();
    const root = join(ctx.universeRoot, 'undo-one-place'), repo = join(root, 'repo'), config = join(root, 'config');
    mkdirSync(repo, { recursive: true }); mkdirSync(config, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    const failures: string[] = [];
    const check = (row: string, part: string, expected: unknown, seen: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(seen)) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`); };
    try {
      setTestStateRoot(null); setElanousConfigDir(config);
      git('init', '-q');
      put('src/ux-sim/worlds/packs/judge/example.yaml', 'scenarios:\n  - id: UNDO-RECORD-ANSWERS-THE-ROW\n    module: src/ux-sim/sim-world/judge/UNDO-RECORD-ANSWERS-THE-ROW.ts\n');
      put('src/ux-sim/sim-world/judge/UNDO-RECORD-ANSWERS-THE-ROW.ts', 'export const scene = true;\n');
      put('src/kit/undo-records/store.ts', 'export const proof = false;\n');
      git('add', '.'); git('commit', '-qm', 'base');
      put('src/kit/undo-records/store.ts', 'export const proof = true;\n');
      git('add', '.'); git('commit', '-qm', 'landed (#101)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const main = git('rev-parse', 'HEAD'), scene = 'judge/UNDO-RECORD-ANSWERS-THE-ROW', text = 'The approval evidence is read', part = 'approval evidence';
      put('src/kit/undo-records/store.ts', 'export const proof = false;\n');
      const patch = git('diff', '--full-index', '--', 'src/kit/undo-records/store.ts') + '\n';
      put('src/kit/undo-records/store.ts', 'export const proof = true;\n');
      const proposal = { cell: 'CELL', row: 'C1', text, scene, parts: [{ text: part, patch }] };
      const hashes = currentHashes(repo, main, scene, ['src/kit/undo-records/store.ts']);
      const record = { cell: proposal.cell, row: proposal.row, part, rowHash: rowTextHash(text), scene, ...hashes, commit: main, patch, firstRedLine: 'C1 approval evidence expected true, observed false', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'worker', time: '2026-01-01T00:00:00.000Z' };
      const proposalFile = join(root, 'proposal.json'); writeFileSync(proposalFile, JSON.stringify({ rows: [proposal] }));
      const program = new Command().exitOverride();
      registerSimCommands(program, { undoMeasure: { repo, onHq: true, evidenceOf: () => '#101', ports: { run: () => { throw Error('unexpected local run'); } }, execute: (() => ({ status: 'ok', stdout: JSON.stringify([{ record, reason: '', withRunId: 'green', withoutRunId: 'red' }]), stderr: '', stdoutTruncated: false })) as never } });
      const oldLog = console.log; console.log = () => {};
      try { await program.parseAsync(['sim', 'undo-measure', '--file', proposalFile, '--host', 'worker', '--json'], { from: 'user' }); } finally { console.log = oldLog; }
      const actual = readUndoStore(config);
      check('C1', 'measuring command sealed count', 1, sealedOnly(config, actual.records).records.length);
      const current = join(config, 'undo-records'), old = join(config, 'nexus', 'undo-records');
      const legacy = () => { mkdirSync(dirname(old), { recursive: true }); if (existsSync(old) || lstatSync(old, { throwIfNoEntry: false })) rmSync(old, { recursive: true }); renameSync(current, old); };
      const proof = { kind: 'sim', ref: scene, status: 'exists' } as const;
      const contract = { contract: 'goal-contract@1' as const, sim: { device: 'judge' as const, status: 'exists' as const }, core: [{ id: 'C1', claim: text, security4: 'none' as const, proof }], edges: [] };
      let judgeCell = { id: 'CELL', title: 'CELL', status: 'yellow', evidence: '#101', contract };
      const judgeFacts = new Map([[101, { pr: 101, merged: true, landedHead: main, files: ['src/kit/undo-records/store.ts'], securityFindings: [],
        binding: { declared: ['CELL'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: ['src/kit/undo-records/store.ts'], grade: 'L2' } }]]);
      const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-UNDO-RECORD-ANSWERS-THE-ROW`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'judge', scenario: 'UNDO-RECORD-ANSWERS-THE-ROW', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
      const memory = fileMemory(config);
      const judgePorts = { memory, cellReviewContext: liveUndoReviewContext(config, repo, main), merged: new Set([101]), freshFacts: () => judgeFacts,
        readCell: () => judgeCell, sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { judgeCell = { ...judgeCell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as typeof judgeCell; }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries, prSimSummaries: () => [], doorHoldMs: 0 } as unknown as ButlerPorts;
      const runEmptyTick = async () => {
        const started = Date.now();
        const view = { now: new Date(started), version: '9.9.9', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [], signDeadlineMs: null };
        const io: JudgeButlerTickIo = { nowMs: Date.now, processStartMs: () => started,
          early: () => ({ tick_wall_budget_sec: 1440, tick_tail_reserve_sec: 300, tick_sign_min_sec: 600, brain_timeout_sec: 90, collect_budget_sec: 120, collect_hard_budget_sec: 600, collect_carry_max_min: 60 }),
          compiled: () => null, lock: () => ({ held: false, release() {} }) as never,
          liveContext: () => ({ view, ports: judgePorts, inbox: null, store: null, stateRoot: config, close() {} }) as never,
          cards: () => undefined as never, voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null,
          inboxPass: (async () => null) as never, beat: () => {}, liveWaitCells: async () => null, journalRollup: async () => {}, l0: () => 'OP' };
        const result = await judgeButlerTickWith(io)({ stateRoot: config });
        return { text: result.text, record: JSON.parse(readFileSync(join(butlerHome(config), 'last-tick.json'), 'utf8')) };
      };
      const tick = await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(), version: '9.9.9', cells: [judgeCell], prFacts: judgeFacts as never, holds: [], blocks: [], hands: [] } as never, judgePorts));
      const answer = memory.cases().find(c => c.kind === 'sign' && c.subject === 'CELL')?.extra?.rowAnswers as Record<string, string> | undefined;
      check('U1', 'judge tick answer by record', `by record ${record.time}`, answer?.C1 ?? (tick.signRefused[0]?.why ?? 'no answer'));
      legacy();
      let movedRoot: string | undefined;
      try { movedRoot = undoStoreRoot(); } catch { /* the checks below report the failed move */ }
      check('E1', 'legacy records moved once count', 1, movedRoot ? readUndoStore(movedRoot).records.length : 0);
      check('E1', 'legacy path becomes a link', true, lstatSync(old, { throwIfNoEntry: false })?.isSymbolicLink() ?? false);
      if (movedRoot) {
        const before = statSync(current).ino; undoStoreRoot(); check('E1', 'second call moves nothing', before, statSync(current).ino);
        check('E1', 'second call keeps each record once', 1, readUndoStore(config).records.length);
      }
      legacy();
      const judgeContext = liveUndoReviewContext(config, repo, main);
      const judge = undoRowRound(judgeContext.stateRoot, repo, main, judgeContext.undoRoot);
      check('C1', 'judge record count', 1, judge.count);
      check('C1', 'judge row answer', record.time, judge('CELL', 'C1', text, scene, new Set()));
      const cells = [{ id: 'OTHER', status: 'yellow', evidence: '#102', updatedAt: '2020', contract }, { id: 'CELL', status: 'yellow', evidence: '#101', updatedAt: '2021', contract }] as never;
      const sources = { merged: new Map([[101, 'head'], [102, 'head']]), landedHead: () => null, mergedHead: () => null, receipt: () => null };
      let jobs: readonly number[] = [];
      legacy();
      liveOrderedFactsRead({ cells, stateRoot: config, pending: new Set(), due: new Set(), sources: sources as never, batch: () => ({ open: () => ({ sources: { ...sources, cells: [] } }) } as never), handOff: value => { jobs = value; } })(new Set([101, 102]));
      check('C1', 'facts order record count', 1, jobs[0] === 101 ? 1 : 0);
      const locked = { cell: 'CELL', rows: [['C1', text]], parts: [{ row: 'C1', part, kind: 'promise', event: 'event', expect: 'expected' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' } as LockedCell;
      locked.sha256 = lockedHash(locked);
      rmSync(old);
      for (const [name, value] of [['locked', [locked]], ['cells', ['CELL']], ['busy', []]] as const) writeFileSync(join(root, `${name}.json`), JSON.stringify(value));
      const grid = new Command().exitOverride(), fleet = grid.command('fleet'); let gridResult: any;
      registerFleetUnion(fleet, { root: () => config, execute: (() => { throw Error('unexpected execution'); }) as never, print: value => { gridResult = value; }, green: { repo, evidenceOf: () => '#101' } });
      await grid.parseAsync(['fleet', 'union', 'measure-chunk', '--locked', join(root, 'locked.json'), '--cells', join(root, 'cells.json'), '--busy', join(root, 'busy.json'), '--base', main, '--places', '1', '--batch', 'batch', '--captain', 'captain', '--out', join(root, 'chunk.json')], { from: 'user' });
      check('C1', 'grid record count', 1, gridResult?.omitted?.filter((row: { reason: string }) => row.reason.includes('already measured: 1 red')).length);
      rmSync(old);
      const list = join(root, 'grid-list'), busy = join(root, 'grid-busy'), lockedFile = join(root, 'grid-locked');
      writeFileSync(list, 'CELL\n'); writeFileSync(busy, ''); writeFileSync(lockedFile, JSON.stringify(locked) + '\n');
      const conductor = { dir: join(config, 'nexus/loop-agents/fleet-conductor'), policy: { grid: { lend: { cells: list, busy, locked: lockedFile } }, ship: { cwd: repo, timeoutSec: 30 } } };
      const lent = await liveLend(() => conductor as never, { evidenceOf: () => '#101' }).work(new Set(), { batch: 'batch', captain: 'captain', places: 1, pieces: 1 });
      check('C1', 'conductor grid record count', 1, typeof lent === 'string' && lent.includes('already measured: 1 red') ? 1 : 0);
      const policy = parseChainPolicy(readFileSync(join(process.cwd(), 'graphs/policies/hq-backup-chain.yaml'), 'utf8'));
      const backupDir = resolveSets(policy, readFileSync(join(process.cwd(), policy.sets.graph), 'utf8'), null).find(item => item.path === 'undo-records')?.path;
      check('C1', 'backup list record count', 1, backupDir ? readFileSync(join(config, backupDir, 'records.jsonl'), 'utf8').trim().split('\n').length : 0);
      put('src/ux-sim/sim-world/judge/UNDO-RECORD-ANSWERS-THE-ROW.ts', 'export const scene = false;\n'); git('add', '.'); git('commit', '-qm', 'scene changed'); const newer = git('rev-parse', 'HEAD');
      const cell = { id: 'CELL', status: 'yellow', evidence: '#101', contract };
      const facts = [{ pr: 101, landedHead: main, files: ['src/kit/undo-records/store.ts'] }];
      legacy();
      const stale = await liveRemeasureStale(config, repo, { main: newer, cells: [{ cell, facts }] } as never, { parts: 1, servers: 1, timeoutMs: 60000 }, { hosts: () => [] });
      check('C1', 'stale finder record count', 1, stale && 'foundStale' in stale ? stale.foundStale : stale);
      legacy();
      undoStoreRoot();
      check('E1', 'legacy link is relative', false, readlinkSync(old).startsWith('/'));
      appendFileSync(join(old, 'records.jsonl'), JSON.stringify({ ...record, part: 'unsealed' }) + '\n');
      check('E1', 'old path writes same file', 2, readUndoStore(config).records.length);
      check('E1', 'unsealed record refused', 1, sealedOnly(config, readUndoStore(config).records).records.length);
      const savedRecords = readFileSync(join(current, 'records.jsonl'), 'utf8');
      writeFileSync(join(current, 'records.jsonl'), JSON.stringify(record) + '\n');
      check('E1', 'judge refuses unsealed record', undefined, undoRowRound(config, repo, main, undoStoreRoot)('CELL', 'C1', text, scene, new Set()));
      writeFileSync(join(current, 'records.jsonl'), savedRecords);
      check('E1', 'key mode retained', 0o600, statSync(join(current, 'seal.key')).mode & 0o777);
      rmSync(old); renameSync(current, old); symlinkSync('nexus/undo-records', current, 'dir');
      check('E1', 'new link to old stays readable', 2, readUndoStore(undoStoreRoot()).records.length);
      check('E1', 'new link to old stays a link', true, lstatSync(current).isSymbolicLink());
      rmSync(current); renameSync(old, current); symlinkSync('../undo-records', old, 'dir');
      rmSync(old); mkdirSync(old); let error = ''; try { undoStoreRoot(); } catch (e) { error = String(e); }
      check('E1', 'both real folders refused', true, error.includes(old) && error.includes(current));
      rmSync(join(butlerHome(config), 'state.json'), { force: true });
      judgeCell = { ...judgeCell, status: 'yellow', evidence: '#101' };
      let readerCalls = 0;
      const fallbackPorts = { ...judgePorts, judgeCriterion: async (input: any) => { readerCalls++; return { trusted: true, requirements: input.requirements.map((row: { id: string }) => ({ id: row.id, classification: 'must', fulfilled: false, evidenceIds: [], reason: 'not measured' })) }; } } as ButlerPorts;
      const fallback = await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(), version: '9.9.9', cells: [judgeCell], prFacts: judgeFacts as never, holds: [], blocks: [], hands: [] } as never, fallbackPorts));
      check('E1', 'unreadable store asks reader', true, readerCalls > 0);
      check('E1', 'unreadable store stays unsigned', 0, fallback.signed.length);
      const unreadableTick = await runEmptyTick();
      check('E1', 'unreadable tick names both folders', true, unreadableTick.record.undoRecords?.includes(old) && unreadableTick.record.undoRecords?.includes(current));
      check('E1', 'unreadable tick log names both folders', true, unreadableTick.text.includes(old) && unreadableTick.text.includes(current));
      rmSync(old, { recursive: true }); rmSync(current, { recursive: true });
      const empty = undoRowRound(config, repo, newer, undoStoreRoot);
      check('E1', 'empty store record count', 0, empty.count);
      check('E1', 'empty store has no answer', undefined, empty('CELL', 'C1', text, scene, new Set()));
      const emptyTick = await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(), version: '9.9.9', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [] } as never, judgePorts));
      check('E1', 'empty tick says where', `undo records: 0 rows read from ${current}`, emptyTick.undoRecords);
      const logged = await runEmptyTick(), sentence = `undo records: 0 rows read from ${current}`;
      check('E1', 'empty last tick', sentence, logged.record.undoRecords);
      check('E1', 'empty tick log', 1, logged.text.split(sentence).length - 1);
    } catch (error) { failures.push(`C1 scene execution: expected all parts to run, observed ${String(error)}`); }
    finally { if (previousConfig) setElanousConfigDir(previousConfig); else resetElanousConfigDir(); setTestStateRoot(previousTest ?? null); }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
