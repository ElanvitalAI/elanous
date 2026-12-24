import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { addHold, expireDue, readHoldEvents, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'HOLD-ENDS-WHEN-STAMPED';
const SCENE = 'judge/RECORD-PROOF';
const PRODUCT = 'src/kit/example.ts';
const SOURCE = 'src/ux-sim/sim-world/judge/RECORD-PROOF.ts';
const PACK = 'src/ux-sim/worlds/packs/judge/RECORD-PROOF.yaml';
const now = new Date('2026-12-25T00:00:00.000Z');
const proof = { kind: 'sim', ref: SCENE, status: 'exists' } as const;
const contract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C1', claim: 'The first result remains available', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'An absent result waits', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The result arrives', proof }] } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A stamped hold ends cell by cell',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stamped'), repo = join(root, 'repo'), state = join(root, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
    const put = (path: string, data: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), data); };
    git('init', '-q');
    put(PACK, `schema: 1\nworld: judge\nscenarios:\n  - id: RECORD-PROOF\n    module: ${SOURCE}\n`);
    put(SOURCE, 'export const measured = true;\n');
    put(PRODUCT, 'export const result = true;\n');
    git('add', '.'); git('commit', '-qm', 'Add fixture');
    const main = git('rev-parse', 'HEAD'), hashes = currentHashes(repo, main, SCENE, [PRODUCT]);
    const texts = { C1: contract.core[0].claim, E1: contract.edges[0].case, U1: `test: ${contract.universe[0].event}` };
    const rows = (cell: string): RowParts[] => Object.entries(texts).map(([row, text]) => ({ cell, row, textHash: rowTextHash(text), scene: SCENE, parts: [{ text: `${row} result` }], at: now.toISOString() }));
    const records = (rs: RowParts[]): Measurement[] => rs.map(row => ({ cell: row.cell, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, scene: SCENE, ...hashes, commit: main,
      patch: `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const result = true;\n+export const result = false;\n`, firstRedLine: `${row.row} result expected true observed false`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: now.toISOString() }));
    const first = rows('FIRST'), second = rows('SECOND');
    writeUndoStore(state, [...first, ...second], records([...first.slice(0, 2), ...second.slice(0, 2)]));
    const options = { now, fact: null };
    const add = (cells: string[], reason: string, unlock: string) => addHold(state, { cells, reason, unlock, owner: 'OP', by: 'OP', ttlMs: 3600000 }, options);
    const held = add(['FIRST', 'SECOND'], 'Wait for evidence', 'stamped');
    const otherUnlocks = ['ready', 'stamped after review', 'merged:#999', 'green:OTHER'].map(unlock => add(['FIRST'], 'Wait for evidence', unlock));
    const restricted = ['money', 'secret', 'deletion', 'customer', 'security', 'keys', 'person'].map(word => add(['FIRST'], `Wait for ${word}`, 'stamped'));
    const wildcard = add(['*'], 'Wait for evidence', 'stamped');
    const cells: CellIn[] = ['FIRST', 'SECOND'].map((id, i) => ({ id, title: id, status: 'yellow', contract: contract as unknown as CellIn['contract'], evidence: `#${i + 101}` }));
    const facts = new Map<number, PrFacts>(cells.map((c, i) => [i + 101, { pr: i + 101, merged: true, landedHead: main, files: [PRODUCT], securityFindings: [], receipt: null, binding: { declared: [c.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts]));
    let signs = 0;
    const ports = { memory: fileMemory(state), cellReviewContext: { stateRoot: state, repo, main }, merged: new Set(facts.keys()), readCell: (id: string) => cells.find(c => c.id === id) ?? null,
      freshFacts: () => facts, sign: () => { signs++; }, expireHolds: (by: string, unlockFacts: Parameters<typeof expireDue>[1]['unlockFacts']) => expireDue(state, { by, unlockFacts }, options),
      post: () => null, answerHand: () => null, escalateHand: () => null } as unknown as ButlerPorts;
    const tick = () => withPolicies({}, () => runTick({ now, version: 'test', cells, prFacts: facts, holds: readHolds(state, now), blocks: [], hands: [] }, ports));
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    await tick();
    check('U1 incomplete rows keep both cells', ['FIRST', 'SECOND'], readHolds(state).find(h => h.id === held.id)?.cells);
    writeUndoStore(state, [], records([first[2]!]));
    await tick();
    check('C1 completed cell is freed', ['SECOND'], readHolds(state).find(h => h.id === held.id)?.cells);
    check('C1 other cell stays held', 'active', readHolds(state).find(h => h.id === held.id)?.state);
    const event = readHoldEvents(state).find(e => e.id === held.id && e.op === 'narrow');
    check('C1 ledger names cell and row count', 'stamped: FIRST, 3 rows answered', event?.reason);
    for (const hold of otherUnlocks) check(`E1 other unlock ${hold.unlock} stays held`, 'active', readHolds(state).find(h => h.id === hold.id)?.state);
    for (const hold of restricted) check(`E1 restricted hold ${hold.reason}`, 'active', readHolds(state).find(h => h.id === hold.id)?.state);
    check('E1 wildcard is not narrowed', ['*'], readHolds(state).find(h => h.id === wildcard.id)?.cells);
    expireDue(state, { by: 'JUDGE-BUTLER', unlockFacts: { merged: new Set(), green: new Set(), stamped: new Map([['*', 3]]) } }, options);
    check('E1 wildcard stays active', 'active', readHolds(state).find(h => h.id === wildcard.id)?.state);
    check('C1 freeing does not sign', 0, signs);
    const recordFile = join(state, 'undo-records', 'records.jsonl');
    const original = readFileSync(recordFile, 'utf8');
    writeFileSync(recordFile, original + JSON.stringify(records([second[2]!])[0]) + '\n');
    await tick();
    check('C1 unsealed record keeps cell held', 'active', readHolds(state).find(h => h.id === held.id)?.state);
    writeFileSync(recordFile, original);
    const stale = records([second[2]!])[0]!;
    writeUndoStore(state, [], [{ ...stale, productFiles: { [PRODUCT]: 'stale' } }]);
    await tick();
    check('C1 stale record keeps cell held', 'active', readHolds(state).find(h => h.id === held.id)?.state);
    writeFileSync(recordFile, original);
    writeUndoStore(state, [], records([second[2]!]));
    writeFileSync(recordFile, readFileSync(recordFile, 'utf8') + '{broken\n');
    await tick();
    check('C1 unreadable record set keeps cell held', 'active', readHolds(state).find(h => h.id === held.id)?.state);
    writeFileSync(recordFile, original);
    writeUndoStore(state, [], records([second[2]!]));
    await tick();
    const closed = readHolds(state).find(h => h.id === held.id);
    check('C1 last cell lifts hold', 'lifted', closed?.state);
    check('C1 lift names cell and row count', 'stamped: SECOND, 3 rows answered', closed?.closeReason);
    ctx.recorder.event('hold-stamped', { failures });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
