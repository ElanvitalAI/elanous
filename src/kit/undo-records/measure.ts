import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Measurement, NumberPromise } from './assessment.js';
import { currentHashes, readUndoStore, rowTextHash, writeUndoStore, type RowParts } from './store.js';
import { execOnHost } from '../host-exec/index.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { isUndoProductPath } from './product-path.js';

export type Proposal = { cell: string; row: string; text: string; scene: string; replacesParts?: boolean; parts: { text: string; number?: NumberPromise; patch: string }[] };
export type SceneRun = { status: 'green' | 'red' | 'error'; firstRedLine: string; runId: string; numbers: Record<string, number>; /** synthetic contract rows observed by the shipped recorder */ events?: readonly string[]; eventIds?: readonly string[] };
type Measured = { record: Measurement; reason: string; withRunId: string; withoutRunId: string };
/** «not measured» takes the place of a red or green that holds for nothing: its reason says why, and the store has no such record. */
export type MeasurementResult = Omit<Measured, 'record'> & { record: Omit<Measurement, 'without'> & { without: Measurement['without'] | 'not measured' } };
export type MeasurePorts = { run: (checkout: string, scene: string, seeds: readonly number[]) => SceneRun; hashes?: typeof currentHashes };

/** The remote worker returns measurements only; the caller authenticates git content before writing. */
export function measureOnHost(input: { repo: string; stateRoot: string; rows: readonly Proposal[]; host: string; evidenceOf: (cell: string) => string | undefined; commit?: string; noStore?: boolean; timeoutMs?: number }, execute: typeof execOnHost = execOnHost): MeasurementResult[] {
  if (input.commit && (!input.noStore || !/^[0-9a-f]{40}$/u.test(input.commit))) throw new Error('a named commit requires a full hash and no store');
  const encoded = Buffer.from(JSON.stringify({ rows: input.rows })).toString('base64');
  const command = `d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; printf %s '${encoded}' | base64 -d > "$d/proposals.json"; eln sim undo-measure --file "$d/proposals.json" --json --worker-no-store${input.commit ? ` --worker-commit ${input.commit}` : ''}`;
  const receipt = execute({ host: input.host, purpose: 'test-run', command, timeoutMs: input.timeoutMs ?? 7_200_000, maxOutputBytes: 8 * 1024 * 1024 });
  if (receipt.status !== 'ok' || receipt.stdoutTruncated) throw new Error(`remote measurement failed: ${receipt.status} ${receipt.stderr}`);
  const results = JSON.parse(receipt.stdout) as MeasurementResult[];
  const expected = input.rows.flatMap(row => row.parts.map(part => ({ row, part })));
  if (!Array.isArray(results) || results.length !== expected.length) throw new Error('remote measurement count mismatch');
  const main = git(input.repo, ['rev-parse', '--verify', `${input.commit ?? 'refs/remotes/origin/main'}^{commit}`]).trim();
  for (let i = 0; i < expected.length; i++) {
    const { row, part } = expected[i]!;
    const result = results[i]!, r = result?.record;
    if (!r || r.cell !== row.cell || r.row !== row.row || r.part !== part.text || r.rowHash !== rowTextHash(row.text) || r.scene !== row.scene || r.patch !== part.patch || !/^[a-f0-9]{40,64}$/u.test(r.commit)) throw new Error('remote measurement does not match proposal');
    if (input.commit && r.commit !== main) throw new Error('remote measurement commit mismatch');
    git(input.repo, ['merge-base', '--is-ancestor', r.commit, main]);
    if (!r.sceneFiles || !r.productFiles) throw new Error('remote measurement missing hashes');
    const paths = Object.keys(r.productFiles);
    const hashes = currentHashes(input.repo, r.commit, r.scene, paths);
    const equal = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
    if (!equal(hashes.sceneFiles, r.sceneFiles) || !equal(hashes.productFiles, r.productFiles)) throw new Error('remote measurement hash mismatch');
    if (r.without === 'red') {
      if (!result.withRunId || !result.withoutRunId) throw new Error('remote measurement missing run ids');
      const changed = git(input.repo, ['apply', '--numstat', '-z'], part.patch).split('\0').filter(Boolean).map(e => e.split('\t')[2]!).sort();
      if (!paths.length || JSON.stringify(changed) !== JSON.stringify(paths.sort())) throw new Error('remote product paths mismatch');
    } else if (r.without !== 'green' && r.without !== 'not measured') throw new Error('invalid remote verdict');
  }
  if (input.noStore) return results;
  // A main from before the cell landed proves nothing about the cell: such a cell is not measured and leaves no record.
  const unmeasured = new Map<string, string>();
  for (const { record } of results) {
    if (unmeasured.has(record.cell)) continue;
    const landed = landedCommits(input.repo, main, input.evidenceOf(record.cell) ?? '');
    const missing = landed.find(l => spawnSync('git', ['-C', input.repo, 'merge-base', '--is-ancestor', l.commit, record.commit], { timeout: 30_000 }).status !== 0);
    if (!landed.length) unmeasured.set(record.cell, 'not measured: no landed pull request of the cell is on main');
    else if (missing) unmeasured.set(record.cell, `not measured: ${record.commit.slice(0, 12)} is older than the landing of #${missing.pr}`);
  }
  const at = new Date().toISOString();
  return storeMeasured(input, main, input.rows.map(row => partsOf(row, at)), results);
}

function partsOf(row: Proposal, at: string): RowParts & { replacesParts?: boolean } {
  return { cell: row.cell, row: row.row, textHash: rowTextHash(row.text), scene: row.scene, parts: row.parts.map(({ text, number }) => ({ text, ...(number ? { number } : {}) })), at, ...(row.replacesParts ? { replacesParts: true } : {}) };
}

/** The only way into the store, for both doors. */
function storeMeasured(input: { repo: string; stateRoot: string; evidenceOf?: (cell: string) => string | undefined }, main: string, rows: readonly (RowParts & { replacesParts?: boolean })[], results: readonly MeasurementResult[]): MeasurementResult[] {
  // A main from before the cell landed proves nothing about the cell: such a cell is not measured and leaves no record.
  const unmeasured = new Map<string, string>();
  for (const { record } of results) {
    if (unmeasured.has(record.cell)) continue;
    const landed = landedCommits(input.repo, main, input.evidenceOf?.(record.cell) ?? '');
    const missing = landed.find(l => spawnSync('git', ['-C', input.repo, 'merge-base', '--is-ancestor', l.commit, record.commit], { timeout: 30_000 }).status !== 0);
    if (!landed.length) unmeasured.set(record.cell, 'not measured: no landed pull request of the cell is on main');
    else if (missing) unmeasured.set(record.cell, `not measured: ${record.commit.slice(0, 12)} is older than the landing of #${missing.pr}`);
  }
  const open = (r: MeasurementResult) => r.record.without === 'not measured' || NO_BASE.test(r.reason);
  let offset = 0;
  const history = [...readUndoStore(input.stateRoot).rows];
  const kept = rows.flatMap(row => {
    const parts = results.slice(offset, offset + row.parts.length);
    offset += row.parts.length;
    if (unmeasured.has(row.cell) || (row.parts.length !== 0 && !parts.some(r => !open(r)))) return [];
    const previous = [...history].reverse().find(r => r.cell === row.cell && r.row === row.row && r.textHash === row.textHash);
    const names = new Set(row.parts.map(part => part.text));
    const replace = row.replacesParts === true && parts.length === row.parts.length && parts.every(r => !open(r) && r.record.without === 'red');
    const { replacesParts: _replace, ...line } = row;
    const next: RowParts = replace
      ? { ...line, replaced: (previous?.parts ?? []).filter(part => !names.has(part.text)).map(part => part.text) }
      : { ...line, parts: [...(previous?.parts ?? []).filter(part => !names.has(part.text)), ...row.parts] };
    history.push(next);
    return [next];
  });
  if (kept.length) writeUndoStore(input.stateRoot, kept, results.filter(r => !open(r)).map(r => r.record).filter((r): r is Measurement => r.without !== 'not measured' && !unmeasured.has(r.cell)));
  return results.map(r => {
    const reason = unmeasured.get(r.record.cell);
    return reason ? { ...r, reason, record: { ...r.record, without: 'not measured', firstRedLine: '' } } : baselineResult(r);
  });
}

/** the scene was not green with the change in place; another failure may stand before it in the reason */
const NO_BASE = /(?:^|; )baseline not green:/u;
function baselineResult(result: MeasurementResult): MeasurementResult {
  return NO_BASE.test(result.reason) ? { ...result, record: { ...result.record, without: 'not measured' } } : result;
}

/** The commits on main whose subject ends with a pull request number that the evidence of the cell names. */
function landedCommits(repo: string, main: string, evidence: string): { pr: string; commit: string }[] {
  const named = [...new Set([...evidence.matchAll(/#(\d{3,6})\b/gu)].map(m => m[1]!))];
  if (!named.length) return [];
  // One walk over main for all of them. A search of its own for each number walked every commit each time (12-25: ten measurings, one core each).
  const subjects = git(repo, ['log', '--format=%H %s', main]).split('\n');
  return named.flatMap(pr => {
    const line = subjects.find(l => l.trimEnd().endsWith(`(#${pr})`));
    return line ? [{ pr, commit: line.split(' ')[0]! }] : [];
  });
}

function git(repo: string, args: string[], input?: string): string {
  const result = spawnSync('git', ['-C', repo, ...args], { input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000 });
  if (result.status !== 0 || result.error) throw new Error((result.stderr || result.error?.message || 'git failed').trim());
  return result.stdout;
}

/** The repository to measure in. An installed copy has no git, so a worker started from it uses this host's own checkout:
 *  the first that exists of the paths host readiness asks for. Main is fetched first; when that fails nothing is measured, because an old main could leave a green record. */
export function measuringCheckout(start: string, home: string, paths: readonly string[], namedCommit?: string): string {
  if (namedCommit && !/^[0-9a-f]{40}$/u.test(namedCommit)) throw new Error('expected a full commit hash');
  const root = [start, ...paths.map(path => join(home, path))].find(dir => {
    if (!existsSync(dir)) return false;
    const found = spawnSync('git', ['-C', dir, 'rev-parse', '--git-dir'], { encoding: 'utf8', timeout: 30_000 });
    return found.status === 0;
  });
  if (!root) throw new Error(`no git checkout at ${start} nor under ${home} at ${paths.join(', ')}`);
  const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 30_000 });
  const repo = top.status === 0 ? top.stdout.trim() : root;
  if (namedCommit) {
    git(repo, ['cat-file', '-e', `${namedCommit}^{commit}`]);
    return repo;
  }
  // The proving door passes its ask's main as namedCommit. A private measured ref
  // alone is not proof that this ordinary measurement has the commits it needs.
  // At HQ many programs move origin/main at once; git then says that it cannot lock it, and the next try finds it moved.
  const once = () => spawnSync('git', ['-C', repo, 'fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'], { encoding: 'utf8', timeout: 120_000 });
  let fetched = once(); for (let again = 0; again < 2 && fetched.status !== 0 && /cannot lock ref/u.test(fetched.stderr ?? ''); again++) fetched = once();
  const why = fetched.stderr?.trim().split('\n')[0] || fetched.error?.message || 'git fetch failed';
  if (fetched.status !== 0) throw new Error(`not measured: main could not be fetched in ${repo}: ${why}`);
  return repo;
}

/** Check before applying; unsupported or non-product changes fail closed. */
export function patchPaths(repo: string, patch: string): string[] {
  if (/^\+(?!\+\+).*\b(?:throw\b|process\s*\.\s*exit\b)/mu.test(patch)) throw new Error('patch adds throw or process.exit');
  if (/^(?:rename |copy |new file mode |deleted file mode |old mode |new mode |GIT binary patch|Binary files )/mu.test(patch)) throw new Error('unsupported patch operation');
  const out = git(repo, ['apply', '--numstat', '-z'], patch);
  const entries = out.split('\0').filter(Boolean);
  const paths = entries.map(entry => {
    const match = /^\d+\t\d+\t(.+)$/u.exec(entry);
    if (!match) throw new Error('unsupported patch format');
    return match[1]!;
  });
  if (!paths.length) throw new Error('patch touches no product file');
  for (const path of paths) {
    if (!isUndoProductPath(path)) throw new Error(`patch touches scene, test, document or non-product file: ${path}`);
    const entry = git(repo, ['ls-tree', 'HEAD', '--', path]);
    if (!entry.startsWith('100644 blob ') && !entry.startsWith('100755 blob ')) throw new Error(`not a regular committed product file: ${path}`);
  }
  git(repo, ['apply', '--check', '--recount', '-'], patch);
  return [...new Set(paths)].sort();
}

/** Run the shipped sim entry point in the disposable checkout, never the calling checkout. `launch` is the one door that starts it. */
export function sceneRunner(dependencies: string, timeoutMs = 400_000, launch: typeof spawnElanousSync = spawnElanousSync): MeasurePorts['run'] {
  return (checkout, scene, seeds) => {
    const state = mkdtempSync(join(tmpdir(), 'undo-scene-'));
    const modules = join(checkout, 'node_modules');
    try {
      if (!existsSync(modules) && existsSync(dependencies)) symlinkSync(dependencies, modules, 'dir');
      const apps = join(checkout, 'apps');
      if (existsSync(apps)) for (const app of readdirSync(apps, { withFileTypes: true })) {
        if (!app.isDirectory()) continue;
        const target = join(apps, app.name, 'node_modules');
        const source = join(dependencies, '..', 'apps', app.name, 'node_modules');
        if (!lstatSync(target, { throwIfNoEntry: false }) && existsSync(source)) symlinkSync(source, target, 'dir');
      }
      const child = launch([`--test=${state}`, 'sim', 'run', scene, '--seeds', seeds.join(','), '--json'], {
        bin: join(checkout, 'bin/elanous.mjs'), stateDir: state, cwd: checkout,
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      });
      if (child.error || child.signal) throw new Error(child.error?.message ?? `signal ${child.signal}`);
      const line = String(child.stdout).split('\n').find(s => s.startsWith('{"schema":"simkit-receipt@1"'));
      if (!line) throw new Error(`missing sim receipt: ${String(child.stderr).slice(-300)}`);
      const receipt = JSON.parse(line) as { verdict: string; scenes?: unknown; runs: { seed: number; scene?: string; runId: string; status: string; firstDiff: string | null; summaryPath: string }[] };
      // A scene file may hold several scenes: the receipt then has one run per scene and seed. Every asked seed has every scene once.
      const named = Array.isArray(receipt.scenes) && receipt.scenes.length && receipt.scenes.every(s => typeof s === 'string') ? receipt.scenes as string[] : null;
      const scenes = named ?? [...new Set(receipt.runs.map(r => r.scene ?? ''))];
      const once = (seed: number, scene: string) => receipt.runs.filter(r => r.seed === seed && (r.scene ?? '') === scene).length === 1;
      if (!receipt.runs.length || receipt.runs.length !== seeds.length * scenes.length || !seeds.every(seed => scenes.every(scene => once(seed, scene)))) throw new Error('incomplete scene runs');
      const first = receipt.runs.find(r => r.seed === seeds[0])!;
      const numbers: Record<string, number> = {};
      const events = new Set<string>();
      // The events of every scene of the first seed, not of the first scene only.
      for (const run of receipt.runs.filter(r => r.seed === seeds[0])) {
        const summary = JSON.parse(readFileSync(run.summaryPath, 'utf8')) as { scenarios: { dir: string }[] };
        for (const scenario of summary.scenarios.slice(0, 1)) {
          const file = join(scenario.dir, 'events.jsonl');
          if (!existsSync(file)) continue;
          for (const entry of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
            const event = JSON.parse(entry) as { kind?: string; data?: { part?: unknown; value?: unknown; row?: unknown; id?: unknown } };
            if (typeof event.kind === 'string') events.add(event.kind);
            if (typeof event.data?.row === 'string') events.add(event.data.row);
            if (typeof event.data?.id === 'string') events.add(event.data.id);
            if (event.kind === 'undo.number' && typeof event.data?.part === 'string' && typeof event.data.value === 'number' && Number.isFinite(event.data.value)) numbers[event.data.part] = event.data.value;
          }
        }
      }
      const failed = receipt.runs.find(r => r.status === 'fail' && r.firstDiff);
      let failureText = failed?.firstDiff ?? '';
      if (failed) {
        const failedSummary = JSON.parse(readFileSync(failed.summaryPath, 'utf8')) as { scenarios: { dir: string; actual?: string }[] };
        const failedScenario = failedSummary.scenarios.find(s => s.actual === 'fail');
        const eventsFile = failedScenario && join(failedScenario.dir, 'events.jsonl');
        if (eventsFile && existsSync(eventsFile)) {
          for (const entry of readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean)) {
            const event = JSON.parse(entry) as { kind?: string; data?: { text?: unknown } };
            if (event.kind === 'kernel.failure-text' && typeof event.data?.text === 'string') failureText = event.data.text;
          }
        }
      }
      // A patch that no longer parses turns every scene red and proves nothing.
      if (failed && /module load failed|SyntaxError|Parse error/iu.test(failed.firstDiff!)) throw new Error(`the patched code does not load: ${failed.firstDiff!.split('\n')[0]}`);
      const status = receipt.verdict === 'green' && receipt.runs.every(r => r.status === 'pass') ? 'green' : failed ? 'red' : 'error';
      return { status, firstRedLine: failureText, runId: first.runId, numbers, events: [...events] };
    } catch (e) { return { status: 'error', firstRedLine: String(e), runId: '', numbers: {}, events: [] }; }
    finally { rmSync(state, { recursive: true, force: true }); }
  };
}

// Preserve the first line and the nonempty lines that describe the difference.
function summarizeRed(text: string): string {
  if (!text.includes('\n')) return text;
  const joined = text.split('\n').filter((line, i) => i === 0 || line.trim()).map((line, i) => i === 0 ? line : line.trim()).join(' ⏎ ');
  return joined.length <= 600 ? joined : `${joined.slice(0, 599)}…`;
}

/** A single isolated main worktree; each distinct scene gets exactly one five-seed baseline. */
export function measureProposals(input: { repo: string; stateRoot: string; rows: readonly Proposal[]; commit?: string; server?: string; noStore?: boolean; evidenceOf?: (cell: string) => string | undefined }, ports: MeasurePorts): MeasurementResult[] {
  const commit = git(input.repo, ['rev-parse', '--verify', `${input.commit ?? 'refs/remotes/origin/main'}^{commit}`]).trim();
  const tmp = mkdtempSync(join(tmpdir(), 'undo-measure-'));
  const checkout = join(tmp, 'checkout');
  let added = false;
  const results: Measured[] = [];
  const rowRecords: RowParts[] = [];
  try {
    git(input.repo, ['worktree', 'add', '--detach', checkout, commit]); added = true;
    const baselines = new Map<string, SceneRun>();
    const cache = new Map<string, { run: SceneRun; paths: string[]; reason: string }>();
    for (const row of input.rows) {
      const at = new Date().toISOString();
      rowRecords.push(partsOf(row, at));
      if (!baselines.has(row.scene)) {
        try { baselines.set(row.scene, ports.run(checkout, row.scene, [1, 2, 3, 4, 5])); }
        catch (e) { baselines.set(row.scene, { status: 'error', firstRedLine: String(e), runId: '', numbers: {} }); }
        finally { git(checkout, ['reset', '--hard', '-q', commit]); git(checkout, ['clean', '-fdq']); }
      }
      const base = baselines.get(row.scene)!;
      for (const part of row.parts) {
        const key = JSON.stringify([row.scene, part.patch]);
        let trial = cache.get(key);
        if (!trial) {
          let paths: string[] = [];
          let reason = '';
          let run: SceneRun = { status: 'error', firstRedLine: '', runId: '', numbers: {} };
          try {
            paths = patchPaths(checkout, part.patch);
            if (base.status !== 'green') throw new Error(`baseline not green: ${base.firstRedLine}`);
            git(checkout, ['apply', '--recount', '-'], part.patch);
            run = ports.run(checkout, row.scene, [1]);
            reason = run.status === 'green' ? 'scene stayed green' : run.status === 'error' ? `run failed: ${run.firstRedLine}` : '';
          } catch (e) { reason = e instanceof Error ? e.message : String(e); }
          finally { git(checkout, ['reset', '--hard', '-q', commit]); git(checkout, ['clean', '-fdq']); }
          trial = { run, paths, reason }; cache.set(key, trial);
        }
        let hashes = { sceneFiles: {} as Readonly<Record<string, string>>, productFiles: {} as Readonly<Record<string, string>> };
        let reason = trial.reason;
        try { hashes = (ports.hashes ?? currentHashes)(input.repo, commit, row.scene, trial.paths); }
        catch (e) { reason = `hash failed: ${String(e)}${reason ? `; ${reason}` : ''}`; }
        const red = !reason && base.status === 'green' && trial.run.status === 'red' && !!trial.run.firstRedLine.trim() && !!base.runId && !!trial.run.runId;
        const withFix = base.numbers[part.text], withoutFix = trial.run.numbers[part.text];
        const record: Measurement = { cell: row.cell, row: row.row, part: part.text, rowHash: rowTextHash(row.text), scene: row.scene, ...hashes, commit, patch: part.patch, firstRedLine: red ? summarizeRed(trial.run.firstRedLine) : reason || 'no red line', greenSeeds: base.status === 'green' ? [1, 2, 3, 4, 5] : [], without: red ? 'red' : 'green', ...(Number.isFinite(withFix) && Number.isFinite(withoutFix) ? { number: { withFix: withFix!, withoutFix: withoutFix! } } : {}), server: input.server ?? hostname(), time: at };
        results.push({ record, reason, withRunId: base.runId, withoutRunId: trial.run.runId });
      }
    }
    if (input.noStore) return results.map(result => {
      if (result.record.without === 'red' || (result.reason === 'scene stayed green' && result.withRunId && result.withoutRunId)) return result;
      return { ...result, reason: result.reason || 'incomplete measurement', record: { ...result.record, without: 'not measured' as const, firstRedLine: '' } };
    });
    return storeMeasured(input, git(input.repo, ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']).trim(), rowRecords, results);
  } finally {
    if (added) git(input.repo, ['worktree', 'remove', '--force', checkout]);
    rmSync(tmp, { recursive: true, force: true });
  }
}
