import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import { execFileSync } from 'node:child_process';
import { parse, stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const ID = 'NEW-STAMP-LOOKED-AT-AGAIN';
const SCENE = 'SETTLED-FORMULA-ONE';
const PROOF = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const NOW = '2026-12-24T09:00:00.000Z';
const texts = { C1: 'The approval decision preserves the evidence', E1: 'A missing evidence item prevents approval', U1: 'The approval receipt identifies the decision' };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: texts.C1, security4: 'none', proof: PROOF }],
  edges: [{ id: 'E1', case: texts.E1, expect: 'pinned', proof: PROOF }],
  universe: [{ id: 'U1', universe: 'test', event: texts.U1, proof: PROOF }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A new sealed record reopens a set-back cell', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'reopen-'));
  const policies = lintAgentDir(join(process.cwd(), 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(process.cwd(), 'graphs', 'triggers') }).compiled?.policies ?? {};
  const installed = process.cwd();
  const failures: string[] = [];
  const cases = [
    { name: 'new sealed record', change: 'new', green: true },
    { name: 'legacy veto', change: 'legacy', green: true },
    { name: 'active hold', change: 'hold', green: false },
    { name: 'product on main', change: 'product', green: false },
    { name: 'same scene measured twice', change: 'remeasured', green: false },
    { name: 'store read fails and recovers', change: 'recovery', green: false },
    { name: 'store read fails with no baseline', change: 'missing', green: false },
    { name: 'type import text', change: 'types', green: false },
    { name: 'older tagged state', change: 'oldtag', green: false },
    { name: 'older state without fingerprint', change: 'nofp', green: false },
    { name: 'scene text on main', change: 'scene', green: true },
    { name: 'another measured part', change: 'part', green: true },
    { name: 'row text measured again', change: 'row', green: true },
    { name: 'missing scene blob', change: 'blob', green: false },
    { name: 'scene blob read twice', change: 'cached', green: true },
    { name: 'scene files fill cache', change: 'large', green: true },
    { name: 'slow scene blob', change: 'slow', green: false },
  ] as const;
  for (const scenario of cases) {
    const repo = join(root, `repo-${scenario.change}`); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const result = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim(); };
    const put = (path: string, body: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); };
    git('init', '-q');
    put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
    put(SOURCE, scenario.change === 'types' ? "import type { Value } from './types.js';\nexport function check(): Value { return 'measured result'; }\n" : "export function check() { return 'measured result'; }\n");
    if (scenario.change === 'types') put('src/ux-sim/sim-world/supervisors/types.ts', 'export type Value = string;\n');
    put(PRODUCT, 'export const approval = true;\n');
    git('add', '.'); git('commit', '-qm', 'evidence'); const main = git('rev-parse', 'HEAD');
    const hashes = currentHashes(repo, main, PROOF.ref, [PRODUCT]);
    const id = `CELL-${scenario.change.toUpperCase()}`, state = join(root, scenario.change), memory = fileMemory(state);
    const event = texts.U1;
    const exampleContract = contract;
    const rows: RowParts[] = Object.entries({ ...texts, U1: event }).map(([row, text]) => ({ cell: id, row, textHash: rowTextHash(row === 'U1' ? `${exampleContract.universe![0]!.universe}: ${text}` : text), scene: PROOF.ref,
      parts: [{ text: `${row} approval` }], at: NOW }));
    const records: Measurement[] = rows.map(row => ({ cell: id, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, ...hashes, scene: row.scene, commit: main,
      patch: `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const approval = true;\n+export const approval = false;\n`,
      firstRedLine: `${row.row} approval check failed`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: NOW }));
    writeUndoStore(state, rows, records);
    let cell: CellIn = { id, title: id, status: 'yellow', contract: exampleContract, evidence: '#101' };
    const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: main, files: [PRODUCT], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } }]]);
    const factFile = join(state, 'facts.json');
    const fact = { ...facts.get(101)!, ledgerHead: main, body: '' };
    writeFileSync(factFile, JSON.stringify(fact));
    writeFileSync(join(state, 'pr-meta.json'), JSON.stringify({ 101: { head: main, files: [PRODUCT], title: id, body: '', headRef: 'branch' } }));
    let rowsRead = 0;
    const readStore = () => { rowsRead++; return JSON.parse(readFileSync(factFile, 'utf8')) as PrFacts; };
    const cache = signingCache(state, () => null, () => {}, { file: join(state, 'sign-cache.json'), rulesRoot: process.cwd(), inactiveRefreshTicks: 100, ruling: () => '' });
    cache.track(() => cache.begin(101)(readStore(), true));
    cache.flush(true);
    const sources: CollectorDeps = { signingCache: cache, merged: new Map([[101, main]]), cacheDir: state,
      landedHead: () => main, cells: [cell], pipelineCells: () => [id], prMeta: () => null,
      receipt: () => fact.receipt, security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }) };
    const reader = fleetFacts({ cache, sources, store: fileDeskStore(join(state, 'desk')), kinds: {} as never,
      build: null, policyHash: null, main, version: '9.9.9', pending: () => {} });
    const readFacts = (sweep = false) => {
      const result = reader([101], sweep, 'cache-only');
      if (!result.has(101)) result.set(101, readStore());
      return result;
    };
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    let asked = 0;
    const reviewContext = { stateRoot: state, repo, main };
    const ports = { memory, cellReviewContext: reviewContext, merged: new Set(facts.keys()), freshFacts: () => readFacts(), readCell: () => cell,
      sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries,
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => { asked++; const answer = await quotingReader(input); if (!answer.trusted) return answer; return { ...answer, requirements: answer.requirements.map(row => ({ ...row, fulfilled: false, reason: 'not measured' })) }; },
    } as unknown as ButlerPorts;
    const tick = async (held = false) => {
      const holds = held ? [{ id: 'H-1', owner: 'OWNER', cells: [id], reason: 'Await approval', unlock: 'Approved', createdAt: NOW, createdBy: 'OWNER', expiresAt: '2026-12-25T09:00:00.000Z', state: 'active' as const, narrowed: 0 }] : [];
      const previous = process.env.ELANOUS_RUNTIME_ROOT;
      process.env.ELANOUS_RUNTIME_ROOT = installed;
      try { return await withPolicies(policies, () => runTick({ now: new Date(NOW), version: '9.9.9', cells: [cell], prFacts: readFacts(true), holds, blocks: [], hands: [] }, ports)); }
      finally { if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previous; }
    };
    const first = await tick();
    const changedClaim = `${texts.C1} again`;
    const changedContract = { ...contract, core: [{ ...contract.core[0]!, claim: changedClaim }] };
    const changedRow = { ...rows[0]!, textHash: rowTextHash(changedClaim) };
    if (['new', 'legacy', 'hold'].includes(scenario.change)) {
      writeUndoStore(state, [changedRow], []);
      records[0] = { ...records[0]!, rowHash: changedRow.textHash };
    }
    const wrong = { ...records[0]!, firstRedLine: 'An unrelated check failed' };
    cell = { ...cell, status: 'yellow', updatedBy: 'OWNER', contract: ['new', 'legacy', 'hold'].includes(scenario.change) ? changedContract : contract };
    await tick();
    const saved = memory.readState();
    if (scenario.change === 'legacy') {
      saved.vetoFp![id] = saved.signedFp![id]!;
      delete saved.vetoContentFp?.[id];
      memory.writeState(saved);
    } else if (scenario.change === 'nofp') {
      delete saved.vetoFp?.[id];
      delete saved.vetoContentFp?.[id];
      memory.writeState(saved);
    }
    const check = (row: string, part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)} for ${id}`);
    };
    const beforeUnchanged = asked;
    const unchanged = await tick();
    check('E1', `${scenario.name} initial veto`, scenario.change !== 'nofp', !!saved.vetoFp?.[id]);
    check('E1', `${scenario.name} unchanged`, 0, unchanged.signed.length);
    check('E1', `${scenario.name} unchanged judgment`, 0, asked - beforeUnchanged);
    check('E1', `${scenario.name} unchanged offer`, 0, unchanged.signRefused.length);
    check('U1', `${scenario.name} initial signature`, 1, first.signed.length);
    if (!['new', 'legacy', 'hold'].includes(scenario.change)) {
      const path = join(state, 'undo-records', 'records.jsonl');
      let restoreBlob: (() => void) | undefined;
      if (scenario.change === 'product' || scenario.change === 'scene' || scenario.change === 'types') {
        put(scenario.change === 'product' ? PRODUCT : scenario.change === 'types' ? 'src/ux-sim/sim-world/supervisors/types.ts' : SOURCE, scenario.change === 'product' ? 'export const approval = false;\n' : scenario.change === 'types' ? 'export type Value = string | number;\n' : "export function check() { return 'changed result'; }\n");
        git('add', '.'); git('commit', '-qm', scenario.name);
        reviewContext.main = git('rev-parse', 'HEAD');
        if (scenario.change === 'scene' || scenario.change === 'types') {
          const updated = currentHashes(repo, reviewContext.main, PROOF.ref, [PRODUCT]);
          writeUndoStore(state, [], records.map(r => ({ ...r, ...updated, commit: reviewContext.main })));
        }
      } else if (scenario.change === 'blob' || scenario.change === 'cached' || scenario.change === 'large' || scenario.change === 'slow') {
        put(SOURCE, `export function check() { return '${scenario.change} blob'; }\n`);
        git('add', '.'); git('commit', '-qm', 'missing blob');
        const commit = git('rev-parse', 'HEAD');
        const updated = currentHashes(repo, commit, PROOF.ref, [PRODUCT]);
        writeUndoStore(state, [], records.map(r => ({ ...r, ...updated, commit })));
        const blob = git('rev-parse', `${commit}:${SOURCE}`);
        if (scenario.change === 'large') {
          const policyRoot = join(repo, 'policy-root');
          const policyDir = join(policyRoot, 'graphs/policies'); mkdirSync(policyDir, { recursive: true });
          const policy = parse(readFileSync(join(installed, 'graphs/policies/judging.yaml'), 'utf8'));
          const entrySize = (file: string) => Buffer.byteLength(JSON.stringify([repo, commit, file])) + Buffer.byteLength(git('show', `${commit}:${file}`) + '\n');
          policy.undo_records.sealed_read_cache_bytes = entrySize(PACK) + entrySize(SOURCE) - 1;
          writeFileSync(join(policyDir, 'judging.yaml'), stringify(policy));
          const previousRoot = process.env.ELANOUS_RUNTIME_ROOT;
          process.env.ELANOUS_RUNTIME_ROOT = policyRoot;
          const object = join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
          const contents = readFileSync(object);
          try {
            const firstRead = undoRowRound(state, repo, main).vetoFingerprint(id);
            unlinkSync(object);
            const secondRead = undoRowRound(state, repo, main).vetoFingerprint(id);
            check('E1', 'scene files first read', true, !!firstRead);
            check('E1', 'scene files second read', undefined, secondRead);
          } finally { writeFileSync(object, contents); if (previousRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previousRoot; }
        } else if (scenario.change === 'cached') {
          const firstRead = undoRowRound(state, repo, main).vetoFingerprint(id);
          unlinkSync(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
          const secondRead = undoRowRound(state, repo, main).vetoFingerprint(id);
          check('E1', 'scene blob first read', true, !!firstRead);
          check('E1', 'scene blob second read', firstRead, secondRead);
        } else if (scenario.change === 'blob') {
          const marker = join(repo, 'fetches');
          const upload = join(repo, 'upload-pack');
          writeFileSync(upload, `#!/bin/sh\nprintf 'fetch\n' >> '${marker}'\nexit 1\n`, { mode: 0o755 });
          git('remote', 'add', 'origin', repo);
          git('config', 'remote.origin.promisor', 'true');
          git('config', 'remote.origin.partialclonefilter', 'blob:none');
          git('config', 'remote.origin.uploadpack', upload);
          const object = join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
          const contents = readFileSync(object);
          restoreBlob = () => writeFileSync(object, contents);
          unlinkSync(object);
        } else {
          const bin = join(repo, 'bin'); mkdirSync(bin);
          const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
          const timeout = parse(readFileSync(join(installed, 'graphs/policies/judging.yaml'), 'utf8')).undo_records.sealed_read_timeout_ms as number;
          writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *'show ${commit}:${PACK}'*) exec /usr/bin/python3 -c 'import time; time.sleep(${Math.ceil(timeout * 3 / 1000)}); raise SystemExit(1)';; esac\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
          const previousPath = process.env.PATH;
          process.env.PATH = `${bin}:${previousPath}`;
          const start = Date.now();
          try {
            const fingerprint = undoRowRound(state, repo, main).vetoFingerprint(id);
            check('E1', 'slow scene blob fingerprint', undefined, fingerprint);
            check('E1', 'slow scene blob elapsed under four limits', true, Date.now() - start < timeout * 4);
            const slow = await tick();
            check('E1', 'slow scene blob signatures', 0, slow.signed.length);
            check('E1', 'slow scene blob baseline', saved.vetoContentFp?.[id], memory.readState().vetoContentFp?.[id]);
          } finally { process.env.PATH = previousPath; }
          continue;
        }
      } else if (scenario.change === 'remeasured') {
        writeUndoStore(state, [], rows.map((row, i) => ({ ...records[i]!, rowHash: row.textHash, time: '2026-12-24T09:02:00.000Z', server: 'another server' })));
      } else if (scenario.change === 'recovery' || scenario.change === 'missing') {
        const original = readFileSync(path, 'utf8');
        const legacy = memory.readState();
        if (scenario.change === 'missing') delete legacy.vetoContentFp?.[id];
        memory.writeState(legacy);
        writeFileSync(path, '{broken\n');
        const failed = await tick();
        check('E1', 'failed read signs', 0, failed.signed.length);
        check('E1', 'failed read baseline', legacy.vetoContentFp?.[id], memory.readState().vetoContentFp?.[id]);
        writeFileSync(path, original);
      } else if (scenario.change === 'oldtag' || scenario.change === 'nofp') {
        const legacy = memory.readState();
        delete legacy.vetoContentFp?.[id];
        memory.writeState(legacy);
      } else if (scenario.change === 'part') {
        const part = { text: 'C1 evidence' };
        writeUndoStore(state, [{ ...rows[0]!, parts: [...rows[0]!.parts, part] }], [{ ...records[0]!, rowHash: rows[0]!.textHash, part: part.text, firstRedLine: 'C1 evidence check failed' }]);
      } else {
        cell = { ...cell, contract: changedContract };
        writeUndoStore(state, [changedRow], []);
        records[0] = { ...records[0]!, rowHash: changedRow.textHash };
        writeUndoStore(state, [], [records[0]!]);
      }
      const result = await tick();
      check(scenario.green ? 'C1' : 'E1', `${scenario.name} signatures`, scenario.green ? 1 : 0, result.signed.length);
      if (scenario.change === 'blob') {
        const marker = join(repo, 'fetches');
        check('E1', 'missing scene blob fetches', 0, existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').length : 0);
        check('E1', 'missing scene blob baseline', saved.vetoContentFp?.[id], memory.readState().vetoContentFp?.[id]);
        restoreBlob!();
        check('E1', 'restored scene blob read', true, !!undoRowRound(state, repo, main).vetoFingerprint(id));
      }
      if (!scenario.green) check('E1', `${scenario.name} offers`, 0, result.signRefused.length);
      continue;
    }
    if (scenario.change === 'new') {
      const path = join(state, 'undo-records', 'records.jsonl');
      const original = readFileSync(path, 'utf8');
      appendFileSync(path, JSON.stringify(records[0]) + '\n');
      const unsealed = await tick();
      check('E1', 'unsealed record keeps veto', 0, unsealed.signed.length);
      check('E1', 'unsealed record is not offered', 0, unsealed.signRefused.length);
      writeFileSync(path, original);
      appendFileSync(path, '{broken\n');
      const unreadable = await tick();
      check('E1', 'unreadable store keeps veto', 0, unreadable.signed.length);
      check('E1', 'unreadable store is not offered', 0, unreadable.signRefused.length);
      writeFileSync(path, '');
      const empty = await tick();
      check('E1', 'no records keep veto', 0, empty.signed.length);
      check('E1', 'no records are not offered', 0, empty.signRefused.length);
      writeFileSync(path, original);
      const beforeWrong = asked;
      writeUndoStore(state, [], [{ ...wrong, time: '2026-12-24T09:01:00.000Z' }]);
      const rechecked = await tick();
      check('E1', 'new wrong record is judged', true, asked > beforeWrong);
      check('E1', 'new wrong record is refused', 1, rechecked.signRefused.length);
    }
    const before = asked;
    const readsBefore = rowsRead;
    const tokenBefore = cache.token(101);
    writeUndoStore(state, [], [records[0]!]);
    const second = await tick(scenario.change === 'hold');
    const green = cell.status === 'green';
    check('U1', `${scenario.name} facts store rows read again`, 0, rowsRead - readsBefore);
    check('U1', `${scenario.name} signing cache key`, tokenBefore, cache.token(101));
    check(scenario.green ? 'C1' : 'E1', `${scenario.name} judgment`, scenario.green, green);
    if (scenario.green) {
      check('C1', `${scenario.name} signed once`, 1, second.signed.length);
      const again = await tick();
      check('C1', `${scenario.name} no repeat`, 0, again.signed.length);
      cell = { ...cell, status: 'yellow', updatedBy: 'OWNER' };
      await tick();
      const againState = memory.readState();
      check('E1', `${scenario.name} second veto`, true, !!againState.vetoFp?.[id]);
      const still = await tick();
      check('E1', `${scenario.name} second veto stands`, 0, still.signed.length);
    } else check('E1', `${scenario.name} no judgment`, 0, asked - before);
    ctx.recorder.event('judge.reopen', { name: scenario.name, green, asked });
  }
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
