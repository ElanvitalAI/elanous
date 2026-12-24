import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { currentHashes, readUndoStore, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { measureOnHost, measureProposals, type Proposal } from '../../../kit/undo-records/measure.js';
import { remeasureStale } from '../../../kit/undo-records/remeasure.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { assessRow, type Measurement } from '../../../kit/undo-records/assessment.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'STALE-RECORD-IS-MEASURED-AGAIN';
const run: SimWorldScenario['run'] = async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'stale-record-')), repo = join(root, 'repo'), state = join(root, 'state');
  const git = (...args: string[]) => {
    const p = spawnSync('git', ['-C', repo, '-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', ...args], { encoding: 'utf8' });
    if (p.status !== 0) throw new Error(p.stderr); return p.stdout.trim();
  };
  const put = (path: string, value: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), value); };
  const failures: string[] = [];
  const want = (promise: string, ok: boolean, detail: unknown) => { if (!ok) failures.push(`${promise}: ${JSON.stringify(detail)}`); };
  try {
    mkdirSync(repo); git('init', '-q');
    put('src/ux-sim/worlds/packs/judge/a.yaml', 'schema: 1\nworld: judge\nscenarios:\n  - id: A\n    module: src/ux-sim/sim-world/judge/a.ts\n');
    put('src/ux-sim/worlds/sim-world-expect.json', JSON.stringify({ schema: 1, entries: { 'judge/A': { expect: 'green', greenSince: 'fixture', reason: 'A promise holds' } } }));
    put('src/ux-sim/sim-world/judge/a.ts', "import { A } from '../../../A';\nimport { B } from '../../../B';\nimport { C } from '../../../C';\nexport const simWorldScenarios = [{ id: 'A', title: 'A promise', run: () => !A ? { ok: false, diff: 'A promise broke' } : !B ? { ok: false, diff: 'B promise broke' } : !C ? { ok: false, diff: 'C promise broke' } : { ok: true } }];\n");
    for (const id of ['A', 'B', 'C']) put(`src/${id}.ts`, `export const ${id} = true;\n`);
    git('add', '.'); git('commit', '-qm', 'landing (#101)'); const old = git('rev-parse', 'HEAD');
    const patch = (id: string) => { put(`src/${id}.ts`, `export const ${id} = false;\n`); const out = git('diff', '--full-index', '--', `src/${id}.ts`); put(`src/${id}.ts`, `export const ${id} = true;\n`); return out + '\n'; };
    const patches = Object.fromEntries(['A', 'B', 'C'].map(id => [id, patch(id)]));
    const rows = ['A', 'B', 'C'].map(id => ({ cell: id, row: 'C1', textHash: rowTextHash(`${id} promise`), scene: 'judge/A', parts: [{ text: `${id} promise` }], at: new Date().toISOString() }));
    const records: Measurement[] = rows.map(row => ({ cell: row.cell, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, scene: row.scene, ...currentHashes(repo, old, row.scene, [`src/${row.cell}.ts`]), commit: old, patch: patches[row.cell]!, firstRedLine: `${row.cell} promise broke`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'previous', time: row.at }));
    writeUndoStore(state, rows, records);
    put('src/ux-sim/sim-world/judge/a.ts', "import { A } from '../../../A';\nexport const simWorldScenarios = [{ id: 'A', title: 'A promise', run: () => A ? { ok: true } : { ok: false, diff: 'A promise broke' } }];\n");
    put('src/C.ts', 'export const C = 5;\n'); git('add', '.'); git('commit', '-qm', 'later landing'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const main = git('rev-parse', 'HEAD'), proof = { kind: 'sim', ref: 'judge/A', status: 'exists' } as const;
    const cells = rows.map(row => ({ cell: { id: row.cell, status: 'yellow', evidence: '#101', contract: { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: `${row.cell} promise`, security4: 'none' as const, proof }], edges: [] } } as CellIn, facts: [{ pr: 101, merged: true, landedHead: old, files: ['src/A.ts'], receipt: null, securityFindings: [], binding: null } as PrFacts] }));
    // Fixture limits only; production reads the operator's policy.
    const limits = { parts: 8, servers: 4, timeoutMs: 60_000 }, wanted = { main, cells };
    // The fake server invokes the shipped scene kernel against the little repository, not an invented verdict.
    const runner = join(root, 'run-fixture.ts');
    const sourceRoot = new URL('../../../../', import.meta.url).pathname;
    writeFileSync(runner, `const input = JSON.parse(process.argv[2]);
const { runSimWorlds } = await import(input.checkout + '/src/ux-sim/sim-world/kernel.ts');
let red = '';
for (const seed of input.seeds) {
  const result = await runSimWorlds({ worldId: 'judge', only: 'A', engine: 'both', seed, stateRoot: input.state, runId: 'seed-' + seed, packRoot: input.checkout + '/src/ux-sim/worlds', expectBaseFile: null, isolate: 'inline', mainRefRoot: input.checkout });
  if (!result.scenarios.length) throw new Error('fixture scene did not run');
  const failed = result.scenarios.find(row => row.actual !== 'pass');
  if (failed && failed.actual !== 'fail') throw new Error(failed.diffFirstLine || 'fixture scene failed to run');
  if (failed) { red = failed.diffFirstLine || 'fixture scene failed without a promise'; break; }
}
console.log('SCENE_RESULT ' + JSON.stringify({ red }));
`);
    let calls = 0;
    const server = (proposal: Proposal, host: string, evidence: string, timeout: number) => {
      calls++;
      const remote = measureProposals({ repo, stateRoot: state, rows: [proposal], noStore: true, server: host }, { run: (checkout, _scene, seeds) => {
        const sceneState = mkdtempSync(join(root, 'fixture-run-'));
        // Keep the tiny git tree: link the shipped runtime into its disposable checkout.
        const overlay = (source: string, target: string): void => {
          for (const entry of readdirSync(source, { withFileTypes: true })) {
            const from = join(source, entry.name), to = join(target, entry.name);
            if (existsSync(to)) { if (entry.isDirectory() && !entry.isSymbolicLink()) overlay(from, to); continue; }
            if (from === join(sourceRoot, 'src/ux-sim/sim-world/kernel.ts')) linkSync(from, to);
            else symlinkSync(from, to, entry.isDirectory() ? 'dir' : 'file');
          }
        };
        overlay(join(sourceRoot, 'src'), join(checkout, 'src'));
        if (existsSync(join(sourceRoot, 'node_modules'))) symlinkSync(join(sourceRoot, 'node_modules'), join(checkout, 'node_modules'), 'dir');
        const child = spawnSync(process.execPath, ['run', runner, JSON.stringify({ checkout, seeds, state: sceneState })], { encoding: 'utf8' });
        if (child.error || child.status !== 0) throw new Error(child.error?.message ?? child.stderr);
        const line = child.stdout.split('\n').find(value => value.startsWith('SCENE_RESULT '));
        if (!line) throw new Error('fixture scene returned no result');
        const result = JSON.parse(line.slice('SCENE_RESULT '.length)) as { red: string };
        return { status: result.red ? 'red' : 'green', firstRedLine: result.red, runId: 'fixture-scene', numbers: {} };
      } });
      if (remote.some(result => result.record.without === 'not measured')) throw new Error(JSON.stringify(remote));
      return measureOnHost({ repo, stateRoot: state, rows: [proposal], host, evidenceOf: () => evidence, timeoutMs: timeout }, (() => {
        if (calls === 1) { put('during-measurement.txt', 'unrelated\n'); git('add', '.'); git('commit', '-qm', 'unrelated during measurement'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); }
        return { status: 'ok', stdout: JSON.stringify(remote), stderr: '', stdoutTruncated: false };
      }) as never);
    };
    const first = await remeasureStale(state, repo, wanted, limits, { hosts: () => ['other'], measure: server });
    want('three stale rows are found and fitting patches are measured on another server', !('skipped' in first) && first.foundStale === 3 && first.measured === 2 && first.red === 1 && first.green === 1 && first.noLongerFits === 1, first);
    want('a run keeps its own row even while it is in progress', readdirSync(join(state, 'loop-agents/judge-butler/undo-remeasure/runs')).length === 1, 'missing run row');
    const runRows = readFileSync(join(state, 'loop-agents/judge-butler/undo-remeasure/runs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    want('each run leaves one count and duration row', runRows.length === 1 && runRows[0].foundStale === 3 && runRows[0].measured === 2 && typeof runRows[0].seconds === 'number', runRows);
    const sealed = readUndoStore(state).records;
    want('red and green measurements are written by the measuring door', sealed.length === 5 && sealed.at(-2)?.without === 'red' && sealed.at(-1)?.without === 'green', sealed.map(r => [r.cell, r.without]));
    const current = currentHashes(repo, git('rev-parse', 'refs/remotes/origin/main'), 'judge/A', ['src/A.ts']);
    const verified = sealedOnly(state, sealed).records;
    const answer = assessRow({ cell: 'A', id: 'C1', textHash: rows[0]!.textHash, scene: 'judge/A', parts: rows[0]!.parts }, current, verified);
    want('main moved by an unrelated commit during the measurement: the record is kept and valid', answer.proven && sealed.at(-2)?.commit === main && git('rev-parse', 'refs/remotes/origin/main') !== main, answer);
    const changedState = join(root, 'changed-row'); writeUndoStore(changedState, rows.slice(0, 1), records.slice(0, 1));
    const changedCell = { ...cells[0]!, cell: { ...cells[0]!.cell, contract: { ...cells[0]!.cell.contract!, core: [{ ...cells[0]!.cell.contract!.core[0]!, claim: 'A changed promise' }] } } };
    const changed = await remeasureStale(changedState, repo, { main, cells: [changedCell] }, limits, { hosts: () => ['other'], measure: server });
    want('row text changed, its parts must be listed again', !('skipped' in changed) && changed.foundStale === 0 && changed.measured === 0 && readUndoStore(changedState).records.length === 1, changed);
    want('the take-out that no longer fits names its cell and row', readFileSync(join(state, 'loop-agents/judge-butler/undo-remeasure/attempts.jsonl'), 'utf8').includes('"cell":"C","row":"C1"'), 'missing C/C1');
    const next = await remeasureStale(state, repo, wanted, limits, { hosts: () => ['other'], measure: server });
    want('a row tried on the same main and scene is never tried again', !('skipped' in next) && next.foundStale === 0 && calls === 2, next);
    put('unrelated.txt', 'no scene or product change\n'); git('add', '.'); git('commit', '-qm', 'unrelated'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const unrelated = git('rev-parse', 'HEAD');
    const greenAgain = await remeasureStale(state, repo, { main: unrelated, cells: cells.slice(1, 2) }, limits, { hosts: () => ['other'], measure: server });
    want('green stays pinned across an unrelated main change', !('skipped' in greenAgain) && greenAgain.foundStale === 0 && calls === 2, greenAgain);
    let release!: () => void, entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const held = runLockedTick(join(state, 'loop-agents/judge-butler/undo-remeasure'), async () => {
      entered(); await new Promise<void>(resolve => { release = resolve; }); return { at: new Date().toISOString() };
    });
    await ready;
    const busy = await remeasureStale(state, repo, wanted, limits, { hosts: () => ['other'], measure: server });
    want('only one remeasurement holds the lease', 'skipped' in busy && busy.skipped === 'tick-running', busy);
    release(); await held;
    const newest = join(root, 'newest');
    const olderCurrent = { ...records[0]!, ...currentHashes(repo, main, 'judge/A', ['src/A.ts']), commit: main };
    writeUndoStore(newest, rows.slice(0, 1), [olderCurrent, records[0]!]);
    const latest = await remeasureStale(newest, repo, { main, cells: cells.slice(0, 1) }, limits, { hosts: () => [] });
    want('the newest full red set is measured even when an older record matches', !('skipped' in latest) && latest.foundStale === 1 && latest.noServer === 1, latest);
    const noServer = join(root, 'no-server'); writeUndoStore(noServer, rows.slice(0, 1), records.slice(0, 1));
    const absent = await remeasureStale(noServer, repo, { main, cells: cells.slice(0, 1) }, limits, { hosts: () => [] });
    want('a row stays pinned when no server is free', !('skipped' in absent) && absent.noServer === 1 && absent.measured === 0, absent);
    const priority = join(root, 'priority'); writeUndoStore(priority, rows.slice(0, 2), records.slice(0, 2));
    const a = cells[0]!, b = cells[1]!;
    const incomplete = { ...a, cell: { ...a.cell, contract: { ...a.cell.contract!, edges: [{ id: 'E1', case: 'missing part', expect: 'pinned' as const, proof }] } } };
    const order: string[] = [];
    const ranked = await remeasureStale(priority, repo, { main, cells: [incomplete, b] }, { ...limits, parts: 1 }, { hosts: () => ['other'], measure: proposal => { order.push(proposal.cell); return []; } });
    want('a cell with every part sealed comes before a cell missing a part', order.join(',') === 'B', { order, ranked });
    const parallel = join(root, 'parallel'); writeUndoStore(parallel, rows.slice(0, 2), records.slice(0, 2));
    let running = 0, maximum = 0;
    const parallelResult = await remeasureStale(parallel, repo, { main, cells: cells.slice(0, 2) }, { ...limits, servers: 2 }, {
      hosts: () => ['first', 'second'], measure: async () => { running++; maximum = Math.max(maximum, running); await new Promise<void>(resolve => setImmediate(resolve)); running--; return []; },
    });
    want('server parallelism follows the supplied policy', maximum === 2, { maximum, parallelResult });
    // Each case drives the real scheduler with a disposable store and a deterministic clock.
    const fakeResult = (proposal: Proposal) => proposal.parts.map(part => ({ record: { ...records[0]!, cell: proposal.cell, row: proposal.row, part: part.text, patch: part.patch }, reason: '', withRunId: 'with', withoutRunId: 'without' }));
    const retryState = join(root, 'retry'); writeUndoStore(retryState, rows.slice(0, 1), records.slice(0, 1));
    let now = 100_000, retries = 0;
    const retryPorts = { hosts: () => ['other'], now: () => now, measure: (proposal: Proposal) => { retries++; if (retries === 1) throw new Error('server disconnected'); return fakeResult(proposal); } };
    await remeasureStale(retryState, repo, { main, cells: cells.slice(0, 1) }, limits, retryPorts);
    now += 1001;
    await remeasureStale(retryState, repo, { main, cells: cells.slice(0, 1) }, limits, retryPorts);
    want('expected failed remote call retried at the same main, observed calls', retries === 2, retries);
    const cappedState = join(root, 'retry-cap'); writeUndoStore(cappedState, rows.slice(0, 1), records.slice(0, 1));
    let failuresCalled = 0;
    const failedPorts = { hosts: () => ['other'], now: () => now, measure: () => { failuresCalled++; throw new Error('disconnected'); } };
    for (const advance of [0, 0, 1001, 1999, 2, 4001]) { now += advance; await remeasureStale(cappedState, repo, { main, cells: cells.slice(0, 1) }, limits, failedPorts); }
    want('expected growing retry waits and at most three calls, observed calls', failuresCalled === 3, failuresCalled);
    const textState = join(root, 'replacement-text'); writeUndoStore(textState, rows.slice(0, 1), records.slice(0, 1));
    let textCalls = 0;
    const textPorts = { hosts: () => ['other'], measure: (proposal: Proposal) => { textCalls++; return fakeResult(proposal); } };
    await remeasureStale(textState, repo, { main, cells: cells.slice(0, 1) }, limits, textPorts);
    const newHash = rowTextHash('A changed promise');
    writeUndoStore(textState, [{ ...rows[0]!, textHash: newHash }], [{ ...records[0]!, rowHash: newHash }]);
    await remeasureStale(textState, repo, { main, cells: [changedCell] }, limits, textPorts);
    want('expected changed row text measured at the same main, observed calls', textCalls === 2, textCalls);
    const conflictState = join(root, 'replacement'); writeUndoStore(conflictState, rows.slice(2), records.slice(2));
    let replacements = 0;
    const replacePorts = { hosts: () => ['other'], measure: (proposal: Proposal) => { replacements++; return fakeResult(proposal); } };
    await remeasureStale(conflictState, repo, { main, cells: cells.slice(2) }, limits, replacePorts);
    put('src/C.ts', 'export const C = 6;\n'); const replacementPatch = git('diff', '--full-index', '--', 'src/C.ts') + '\n'; put('src/C.ts', 'export const C = 5;\n');
    writeUndoStore(conflictState, [], [{ ...records[2]!, patch: replacementPatch }]);
    await remeasureStale(conflictState, repo, { main, cells: cells.slice(2) }, limits, replacePorts);
    want('expected replacement take-out measured at the same main, observed calls', replacements === 1, replacements);
    const eligibleState = join(root, 'eligible'); writeUndoStore(eligibleState, rows.slice(0, 1), records.slice(0, 1));
    const chosen: string[] = [];
    await remeasureStale(eligibleState, repo, { main, cells: cells.slice(0, 1) }, { ...limits, servers: 1 }, { hosts: () => ['previous', 'other'], measure: (proposal, host) => { chosen.push(host); return fakeResult(proposal); } });
    want('expected eligible server other after filtering, observed servers', chosen.join(',') === 'other', chosen);
    const largeState = join(root, 'large');
    const largeRow = { ...rows[0]!, parts: [{ text: 'A promise' }, { text: 'second part' }] };
    writeUndoStore(largeState, [largeRow], [records[0]!, { ...records[0]!, part: 'second part' }]);
    let largeParts = 0;
    await remeasureStale(largeState, repo, { main, cells: cells.slice(0, 1) }, { ...limits, parts: 1 }, { hosts: () => ['other'], measure: proposal => { largeParts = proposal.parts.length; return fakeResult(proposal); } });
    want('expected oversized first row measured alone with two parts, observed parts', largeParts === 2, largeParts);
    for (const name of ['security', 'money', 'deletion', 'customer', 'device']) {
      const isolated = join(root, name); writeUndoStore(isolated, rows.slice(0, 1), records.slice(0, 1));
      const base = cells[0]!, contract = base.cell.contract!;
      const cell = { ...base.cell, title: name === 'security' ? 'A' : name, contract: { ...contract, core: contract.core.map(r => ({ ...r, security4: name === 'security' ? 'secret' as const : 'none' as const, proof: name === 'device' ? { ...r.proof, kind: 'device' as const } : r.proof })) } };
      const result = await remeasureStale(isolated, repo, { main, cells: [{ cell, facts: base.facts }] }, limits, { hosts: () => ['other'], measure: server });
      want(`${name} cell stays pinned`, !('skipped' in result) && result.foundStale === 0 && result.measured === 0, result);
    }
    ctx.recorder.event('stale-record', { first, calls });
  } catch (e) { failures.push(`the shipped remeasurement step completes: ${String(e)}`); }
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A stale record is measured again', run }];
