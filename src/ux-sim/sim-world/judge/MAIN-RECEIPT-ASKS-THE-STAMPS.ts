import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { GREEN_RULES, judgeCell, security4Hits, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { mainReceiptForLanded } from '../../../land-graph/receipt-rules.js';
import { readMainReceiptProof } from '../../../land-graph/main-receipt-proof.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'MAIN-RECEIPT-ASKS-THE-STAMPS';
const SCENE = 'SETTLED-FORMULA-ONE';
const REF = `supervisors/${SCENE}`;
const OTHER_REF = 'supervisors/AMEND-ROWS-ONE-DOOR';
const SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const OTHER_SOURCE = 'src/ux-sim/sim-world/supervisors/AMEND-ROWS-ONE-DOOR.ts';
const AUTO_SOURCE = 'src/ux-sim/sim-world/supervisors/auto-scene.ts';
const HELPER = 'src/ux-sim/sim-world/supervisors/ordinary-helper.ts';
const AUTO_EXPECT = 'src/ux-sim/worlds/expect/supervisors/auto-scene.json';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const PRODUCT = 'src/kit/example.ts';
const TEST = 'src/kit/example.test.ts';
const NOW = '2026-12-24T09:00:00.000Z';
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const texts = { C1: 'The approval decision preserves the evidence', E1: 'A missing evidence item prevents approval', U1: 'The approval receipt identifies the decision' };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: texts.C1, security4: 'none', proof }],
  edges: [{ id: 'E1', case: texts.E1, expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: texts.U1, proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Fresh row records answer a rewritten main receipt', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'main-receipt-')), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => { const result = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim(); };
  const receiptGit: ReturnType<typeof gitAt> = (args, opts) => gitAt(repo)(args, { ...opts, env: {} });
  const put = (path: string, body: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); };
  const failures: string[] = [];
  const check = (row: string, part: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  try {
    git('init', '-q');
    put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: AMEND-ROWS-ONE-DOOR\n    module: ${OTHER_SOURCE}\n`);
    put(OTHER_SOURCE, "export function check() { throw new Error('C1 previous failure'); }\n");
    put(AUTO_SOURCE, "export function check() { throw new Error('C1 previous failure'); }\n");
    put(HELPER, 'export const helper = false;\n');
    put(AUTO_EXPECT, JSON.stringify({ schema: 1, entries: { 'supervisors/AUTO-SCENE': { expect: 'green', reason: 'Check the scene', greenSince: '2026-12-24' } } }));
    git('add', '.'); git('commit', '-qm', 'previous scene');
    put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n  - id: AMEND-ROWS-ONE-DOOR\n    module: ${OTHER_SOURCE}\n`);
    put(SOURCE, "export function check() { throw new Error('C1 approval failed'); }\n");
    put(OTHER_SOURCE, "export function check() { throw new Error('C1 approval failed'); }\n");
    put(AUTO_SOURCE, "export function check() { throw new Error('C1 approval failed'); }\n");
    put(HELPER, 'export const helper = true;\n');
    put(PRODUCT, Object.keys(texts).map(row => `export const ${row} = true;\n`).join(''));
    put(TEST, 'test("approval", () => expect(true).toBe(true));\n');
    git('add', '.'); git('commit', '-qm', ID); const landing = git('rev-parse', 'HEAD');
    const rewritten = "import * as product from '../../../kit/example.ts';\nexport function check(row: string, actual = Number((product as Record<string, boolean>)[row] ?? false)) { if (actual !== 1) throw new Error(`${row} approval expected 1, observed ${actual}`); return true; }\n";
    put(SOURCE, rewritten);
    put(OTHER_SOURCE, rewritten);
    put(AUTO_SOURCE, rewritten);
    put(HELPER, 'export const helper = Boolean(1);\n');
    const productLines = Object.keys(texts).map(row => `export const ${row} = Boolean(1);\n`);
    put(PRODUCT, productLines.join(''));
    git('add', '.'); git('commit', '-qm', 'rewrite the scene diagnostic'); const main = git('rev-parse', 'HEAD');
    const scene = await import(join(repo, SOURCE));
    const otherScene = await import(join(repo, OTHER_SOURCE));
    const autoScene = await import(join(repo, AUTO_SOURCE));
    const servers = ['first', 'second'].filter(() => [1, 2, 3, 4, 5].every(() => Object.keys(texts).every(row => scene.check(row) === true && otherScene.check(row) === true && autoScene.check(row) === true)));
    check('C1', 'scene green on two servers', 2, servers.length);
    let red = '';
    try { scene.check('C1', 2); } catch (error) { red = (error as Error).message; }
    check('U1', 'rewritten red text says the numbers', 'C1 approval expected 1, observed 2', red);
    const redLines = new Map<string, string>(), patches = new Map<string, string>();
    for (const [index, row] of Object.keys(texts).entries()) {
      put(PRODUCT, productLines.filter((_, i) => i !== index).join(''));
      const patch = gitAt(repo)(['diff', '--', PRODUCT], { env: {} });
      const without = spawnSync(process.execPath, ['-e', `import { check } from './${SOURCE}'; try { check(${JSON.stringify(row)}); } catch (error) { console.error(error.message); process.exit(1); }`], { cwd: repo, encoding: 'utf8' });
      put(PRODUCT, productLines.join(''));
      const first = (without.stderr ?? '').trim().split('\n')[0] ?? '';
      check(row, 'its removal patch is readable', 0, patch.status);
      check(row, 'its product line turns the scene red', 1, without.status);
      check(row, 'its red text names the result', `${row} approval expected 1, observed 0`, first);
      redLines.set(row, first);
      patches.set(row, patch.stdout);
    }
    const hashes = currentHashes(repo, main, REF, [PRODUCT]);
    const collected = collectPrFacts([101], { merged: new Map([[101, landing], [102, main]]), landedHead: () => landing, mainReceiptGit: receiptGit,
      prMeta: pr => ({ head: pr === 101 ? landing : main, files: [PRODUCT, TEST, SOURCE, OTHER_SOURCE, AUTO_SOURCE, HELPER, PACK], title: pr === 101 ? ID : 'OTHER-CELL', body: '' }),
      cells: [{ id: ID }], receipt: () => ({ pr: 101, head: landing, measuredOn: main, servers, scenes: [REF, 'supervisors/AMEND-ROWS-ONE-DOOR', 'supervisors/AUTO-SCENE'], tests: [TEST], dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 } }),
      security: () => [], securityPostLand: () => true });
    const kept = collected.get(101);
    check('C1', 'collector keeps refused proof', 'main-receipt-part-lost', kept?.mainReceiptCheck?.reason);
    check('C1', 'collector keeps rewritten product and scenes', 7, kept?.mainReceiptProof?.files.reduce((n, file) => n + (file.lostLines?.length ?? 0), 0));
    const policies = lintAgentDir(join(process.cwd(), 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(process.cwd(), 'graphs', 'triggers') }).compiled?.policies ?? {};
    const cases = ['complete', 'part-lost', 'part-exchanged', 'part-added', 'two-scenes-one-ran', 'two-receipts-one-ran', 'two-receipts-both-ran', 'lists-before-seals', 'list-seal-changed', 'helper', 'auto-ran', 'auto-not-run', 'missing-row', 'stale-row', 'removed-scene', 'removed-test', 'removed-assertion', 'removed-product', 'security', 'money', 'customer', 'deletion', 'scene-not-run', 'proof-scene-not-run', 'test-not-run', 'identity', 'landing-missing', 'reverted', 'one-server', 'blank-server', 'old-main'] as const;
    for (const name of cases) {
      const state = join(root, name), memory = fileMemory(state);
      const rows: RowParts[] = Object.entries(texts).map(([row, text]) => ({ cell: ID, row, textHash: rowTextHash(row === 'U1' ? `test: ${text}` : text), scene: REF, parts: [{ text: `${row} approval` }], at: NOW }));
      const twoScenes = name === 'two-scenes-one-ran' || name === 'two-receipts-one-ran' || name === 'two-receipts-both-ran';
      if (twoScenes) rows[1] = { ...rows[1]!, scene: OTHER_REF };
      const records: Measurement[] = rows.map(row => ({ cell: ID, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, ...hashes, scene: row.scene, commit: main,
        patch: patches.get(row.row)!,
        firstRedLine: redLines.get(row.row)!, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: NOW }));
      if (twoScenes) records[1] = { ...records[1]!, ...currentHashes(repo, main, OTHER_REF, [PRODUCT]) };
      if (name === 'part-lost' || name === 'part-added' || name === 'part-exchanged') {
        const prior = { ...rows[0]!, textHash: rowTextHash('Earlier approval promise'), parts: name === 'part-lost' ? [...rows[0]!.parts, { text: 'earlier approval part' }] : name === 'part-exchanged' ? [{ text: 'earlier approval part' }] : rows[0]!.parts };
        writeUndoStore(state, [prior], []);
        if (name === 'part-added') {
          rows[0] = { ...rows[0]!, parts: [...rows[0]!.parts, { text: 'additional approval part' }] };
          records.push({ ...records[0]!, part: 'additional approval part' });
        }
      }
      writeUndoStore(state, rows, name === 'missing-row' ? records.filter(row => row.row !== 'E1') : name === 'stale-row' ? records.map(row => row.row === 'E1' ? { ...row, productFiles: { [PRODUCT]: 'stale' } } : row) : records);
      if (name === 'lists-before-seals' || name === 'list-seal-changed') {
        const listFile = join(state, 'undo-records', 'rows.jsonl');
        writeFileSync(listFile, readFileSync(listFile, 'utf8').split('\n').filter(Boolean).map(line => {
          const { seal, ...list } = JSON.parse(line);
          return JSON.stringify(name === 'lists-before-seals' ? list : { ...list, seal: `${seal.slice(1)}0` });
        }).join('\n') + '\n');
      }
      const caseContract = twoScenes ? { ...contract, edges: contract.edges.map(row => ({ ...row, proof: { ...proof, ref: OTHER_REF } })) } : contract;
      let cell: CellIn = { id: ID, title: name === 'money' || name === 'customer' || name === 'deletion' ? name : ID, status: 'yellow', contract: caseContract, evidence: name.startsWith('two-receipts-') ? '#101 #102' : '#101' };
      const changedSource = name === 'scene-not-run' ? OTHER_SOURCE : name === 'auto-ran' || name === 'auto-not-run' ? AUTO_SOURCE : name === 'helper' ? HELPER : SOURCE;
      const files = [...new Set([PRODUCT, TEST, SOURCE, changedSource, ...(twoScenes ? [OTHER_SOURCE] : []), ...(name === 'complete' ? [OTHER_SOURCE, AUTO_SOURCE, HELPER] : []), PACK])];
      const proofFiles = [
        { path: PRODUCT, currentPath: PRODUCT, test: false, added: name !== 'removed-product', exists: name !== 'removed-product', lostAssertions: [], retainedLines: 0, replacements: [], lostLines: [{ line: 1, text: 'export const C1 = true;' }] },
        { path: TEST, currentPath: TEST, test: true, added: true, exists: name !== 'removed-test', lostAssertions: name === 'removed-assertion' ? [{ text: 'expect(true).toBe(true)' }] : [], retainedLines: 1, replacements: [] },
        { path: changedSource, currentPath: changedSource, sceneChecks: { landing: 1, main: 1 }, test: false, added: true, exists: true, lostAssertions: [], retainedLines: 0, replacements: [], lostLines: [{ line: 1, text: "export function check() { throw new Error('C1 approval failed'); }" }] },
        { path: PACK, currentPath: PACK, test: false, added: true, exists: true, lostAssertions: [], retainedLines: 1, replacements: [], lostLines: [], scenes: [{ id: REF, exists: name !== 'removed-scene' }] },
      ];
      const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: landing, files: name === 'security' ? [...files, 'src/auth/access.ts'] : files, securityFindings: [],
        binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { pr: name === 'identity' ? 102 : 101, head: landing, measuredOn: main, servers: name === 'one-server' ? [servers[0]!, servers[0]!] : name === 'blank-server' ? ['', servers[1]!] : servers, scenes: name === 'proof-scene-not-run' ? [] : name === 'complete' ? [REF, 'supervisors/AMEND-ROWS-ONE-DOOR', 'supervisors/AUTO-SCENE'] : name === 'auto-ran' ? [REF, 'supervisors/AUTO-SCENE'] : [REF], tests: name === 'test-not-run' ? [] : [TEST], dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [TEST], grade: 'L2' },
        mainReceiptCheck: { accepted: false, reason: 'main-receipt-part-lost' },
        mainReceiptProof: name === 'complete' ? kept?.mainReceiptProof : { pr: 101, head: landing, landing, measuredOn: main, ancestor: name !== 'landing-missing', reverted: name === 'reverted', files: proofFiles } }]]);
      const fact = facts.get(101)!;
      if (name === 'two-receipts-one-ran' || name === 'two-receipts-both-ran') {
        facts.set(102, { ...fact, pr: 102, receipt: { ...fact.receipt!, pr: 102, scenes: [REF, OTHER_REF] }, mainReceiptProof: { ...fact.mainReceiptProof!, pr: 102 } });
      }
      if (name === 'two-receipts-both-ran') facts.set(101, { ...fact, receipt: { ...fact.receipt!, scenes: [REF, OTHER_REF] } });
      const direct = mainReceiptForLanded({ receipt: fact.receipt!, pr: fact.pr, head: landing, cell: ID, cellContext: `${ID} ${cell.title}`,
        securityPaths: security4Hits(fact.files!), proof: fact.mainReceiptProof, stampedRows: true });
      const directReason: Partial<Record<typeof name, string>> = {
        complete: 'accepted', 'removed-scene': 'main-receipt-part-lost', 'removed-product': 'main-receipt-part-lost', 'removed-test': 'main-receipt-test-deleted',
        'removed-assertion': 'main-receipt-assertion-lost', security: 'main-receipt-security-path', money: 'main-receipt-excluded-cell',
        customer: 'main-receipt-excluded-cell', deletion: 'main-receipt-excluded-cell', 'proof-scene-not-run': 'main-receipt-scene-not-run',
        'test-not-run': 'main-receipt-test-not-run', identity: 'main-receipt-identity', 'landing-missing': 'main-receipt-landing-missing',
        reverted: 'main-receipt-reverted', 'one-server': 'main-receipt-servers', 'blank-server': 'main-receipt-servers',
      };
      if (directReason[name]) check(name === 'complete' ? 'C1' : 'E1', `${name} receipt reason`, directReason[name], direct.reason);
      let stampReads = 0;
      const verdict = judgeCell(cell, facts, GREEN_RULES, () => { stampReads++; return false; });
      if (directReason[name] && name !== 'complete') check('E1', `${name} does not read records`, 0, stampReads);
      if (name === 'complete') check('C1', 'only rewritten lines read records', 1, stampReads);
      if (!['complete', 'part-lost', 'part-exchanged', 'part-added', 'two-scenes-one-ran', 'two-receipts-one-ran', 'two-receipts-both-ran', 'lists-before-seals', 'list-seal-changed', 'helper', 'auto-ran', 'auto-not-run', 'missing-row', 'stale-row', 'scene-not-run', 'old-main'].includes(name)) {
        check('E1', `${name} judge refuses`, true, verdict.kind !== 'sign');
        continue;
      }
      const summaries = [101, ...(name.startsWith('two-receipts-') ? [102] : [])].flatMap(pr => [SCENE, ...(twoScenes ? ['AMEND-ROWS-ONE-DOOR'] : [])].flatMap(scenario => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${landing.slice(0, 12)}-s${seed}-${scenario}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }))));
      let factReads = 0;
      const ports = { memory, cellReviewContext: { stateRoot: state, repo, main: name === 'old-main' ? landing : main }, merged: new Set(facts.keys()), freshFacts: () => { factReads++; return facts; }, readCell: () => cell,
        sceneWorlds: (world: string) => world === 'supervisors' ? new Set([SCENE, 'AMEND-ROWS-ONE-DOOR']) : undefined,
        sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries, judgeCriterion: quotingReader,
      } as unknown as ButlerPorts;
      const result = await withPolicies(policies, () => runTick({ now: new Date(NOW), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
      if (name === 'missing-row' || name === 'stale-row' || name === 'scene-not-run' || name === 'auto-not-run') check(name === 'scene-not-run' || name === 'auto-not-run' ? 'U1' : 'E1', `${name} receipt remains refused`, 0, factReads);
      const expectedSign = ['complete', 'part-added', 'two-receipts-both-ran', 'lists-before-seals', 'helper', 'auto-ran'].includes(name), signed = result.signed.length > 0;
      const descriptions: Partial<Record<typeof name, string>> = {
        'two-scenes-one-ran': `one receipt missed ${OTHER_REF}, signed`,
        'two-receipts-one-ran': `receipt 101 missed ${OTHER_REF}, receipt 102 ran it, signed`,
        'two-receipts-both-ran': 'both receipts ran both scenes, signed',
        'part-exchanged': 'earlier part exchanged for another part, signed',
        'part-added': 'earlier part kept with one added, signed',
      };
      check(expectedSign ? 'C1' : 'E1', descriptions[name] ?? name, expectedSign, signed === expectedSign ? signed : { signed, refused: result.signRefused, waiting: result.notSigned });
      if (name === 'two-scenes-one-ran' || name === 'two-receipts-one-ran') check('E1', `receipt 101 missing ${OTHER_REF}, refusal text`, true, [...result.notSigned, ...result.signRefused].some(item => item.why.includes(`#101 receipt did not run ${OTHER_REF} for E1`)));
      if (name === 'complete') check('U1', 'rewritten scene diagnostic', true, (cell.evidence ?? '').includes('7 rewritten lines, all rows proven on main'));
      ctx.recorder.event('main-receipt.stamps', { name, signed: result.signed.length, refused: result.signRefused });
    }
    const withChecks = (second: string) => `function verify(expected: number, observed: number) { if (expected !== observed) throw new Error('different'); }
export function check() {
  verify(1, 1);
  ${second}
  return true;
}
`;
    for (const [form, first, reworded] of [['helper', 'verify(2, 2);', 'verify(3, 3);'],
      ['failure list', "if (sum !== 2) failures.push('C1 sum');", "if (sum !== 2) failures.push(`C1 sum was ${sum}`);"],
      ['imported comparison', "equal('C1 sum', 2, sum);", "equal('C1 the sum', 2, sum);"]] as const) {
    put(SOURCE, withChecks(first));
    git('add', '.'); git('commit', '-qm', ID); const checkLanding = git('rev-parse', 'HEAD');
    for (const [name, second] of [['lost check', ''], ['reworded check', reworded]] as const) {
      put(SOURCE, withChecks(second));
      git('add', '.'); git('commit', '-qm', name); const checkMain = git('rev-parse', 'HEAD');
      const checked = readMainReceiptProof(receiptGit, 103, checkLanding, checkLanding, checkMain, () => ({ title: 'another cell' }));
      const receipt = { pr: 103, head: checkLanding, measuredOn: checkMain, servers, scenes: [REF], tests: [], dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, grade: 'L2' };
      const fact: PrFacts = { pr: 103, merged: true, landedHead: checkLanding, files: [SOURCE], securityFindings: [], binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true, receipt, mainReceiptCheck: { accepted: false, reason: 'main-receipt-part-lost' }, mainReceiptProof: checked };
      const checkCell: CellIn = { id: ID, title: ID, status: 'yellow', contract, evidence: '#103' };
      const verdict = judgeCell(checkCell, new Map([[103, fact]]), GREEN_RULES, () => true);
      if (name === 'lost check') check('E1', `receipt after a scene lost a check (${form})`, `#103 main-receipt-scene-checks-lost ${SOURCE}: 3 checks at the landing, 2 on main`, verdict.kind === 'missing' ? verdict.missing[0] : verdict.kind);
      else check('C1', `receipt after a scene check was reworded (${form})`, 'sign', verdict.kind === 'missing' ? verdict.missing : verdict.kind);
    }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
} }];
