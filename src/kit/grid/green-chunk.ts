import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isProduct } from '../../worker/self-check.js';
import { currentHashes, readUndoStore, rowTextHash } from '../undo-records/store.js';
import { sealedOnly } from '../undo-records/seal.js';
import { checkParts, landedReversePatch, makePieces, measurePiece, type LockedCell, type Unmeasured } from './green-measure.js';
import { type MeasurePorts, type Proposal } from '../undo-records/measure.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { parseEnvelope, type WorkEnvelope } from './envelope.js';
import type { Chunk } from './captain-live.js';

export const isLandedProduct = (path: string) => isProduct(path) && /^(?:src|apps|graphs|scripts)\//u.test(path) && !path.startsWith('src/ux-sim/') && !/(?:^|\/)(?:test|tests|__tests__|docs?)(?:\/|$)|(?:\.test\.|\.spec\.|\.sim\.|\.md$)/iu.test(path);

/** The squash commit of every pull request in the history of `base`, newest first. Read once for a chunk: asking git for each number took minutes for 272 cells. */
export function landings(repo: string, base: string): ReadonlyMap<string, string> | null {
  if (!/^[0-9a-f]{40}$/u.test(base)) throw new Error('expected full commit id');
  const log = spawnSync('git', ['-C', repo, 'log', '--format=%H %s', base], { encoding: 'utf8', timeout: 120_000, maxBuffer: 256 * 1024 * 1024 });
  if (log.status !== 0) return null;
  const found = new Map<string, string>();
  for (const line of log.stdout.split('\n')) { const m = /^([0-9a-f]{40}) .*\(#(\d{3,6})\)\s*$/u.exec(line); if (m && !found.has(m[2]!)) found.set(m[2]!, m[1]!); }
  return found;
}

/** Find squash landings from board evidence, never from a body's description. */
export function landedFiles(repo: string, base: string, evidence: string, landed = landings(repo, base)): { commits: string[]; files: string[] } | null {
  if (!/^[0-9a-f]{40}$/u.test(base)) throw new Error('expected full commit id');
  const run = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
  const prs = [...new Set([...evidence.matchAll(/#(\d{3,6})\b/gu)].map(match => match[1]!))];
  if (!prs.length) return null;
  const commits: string[] = [], files = new Set<string>();
  for (const pr of prs) {
    // The evidence also names pull requests that were closed or are still open.
    const commit = landed?.get(pr);
    if (!commit) continue;
    const diff = run('diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', '-z', `${commit}^`, commit);
    if (diff.status !== 0) return null;
    commits.push(commit);
    for (const path of diff.stdout.split('\0')) if (path && isLandedProduct(path)) files.add(path);
  }
  return commits.length ? { commits, files: [...files].sort() } : null;
}

/** A previous measurement counts for the exact committed row and scene, and for the product files the record itself names: the rule of assess (../undo-records/assessment.ts), which decides what is green. */
export function storedParts(repo: string, stateRoot: string, base: string, cells: readonly LockedCell[]) {
  const records = sealedOnly(stateRoot, readUndoStore(stateRoot).records).records;
  const same = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => {
    const keys = Object.keys(a);
    return keys.length > 0 && keys.length === Object.keys(b).length && keys.every(k => !!a[k] && a[k] === b[k]);
  };
  return cells.flatMap(cell => cell.parts.filter(part => part.kind === 'promise').flatMap(part => {
    const text = cell.rows.find(row => row[0] === part.row)?.[1];
    if (text === undefined) return [];
    const found = [...records].reverse().find(record => {
      if (record.cell !== cell.cell || record.row !== part.row || record.part !== part.part || record.rowHash !== rowTextHash(text)) return false;
      if (!record.patch || !record.scene || !record.commit || !record.server || !record.time || !record.firstRedLine.trim() || record.greenSeeds.length !== 5 || ![1, 2, 3, 4, 5].every(seed => record.greenSeeds.includes(seed))) return false;
      try {
        const hashes = currentHashes(repo, base, record.scene, Object.keys(record.productFiles));
        return same(record.sceneFiles, hashes.sceneFiles) && same(record.productFiles, hashes.productFiles);
      } catch { return false; }
    });
    return found ? [{ cell: cell.cell, row: part.row, part: part.part, without: found.without }] : [];
  }));
}


/** Construct the chunk only; this does not start a captain or a body. */
export function makeGreenChunk(input: { repo: string; stateRoot: string; base: string; batch: string; captain: string; places: number; names: readonly string[]; busy: readonly string[]; locked: readonly LockedCell[]; evidenceOf: (cell: string) => string | undefined; /** the contract rows as they stand: a list of an older text does not count */ now?: Readonly<Record<string, readonly (readonly string[])[]>> }): { chunk: Chunk; omitted: { cell: string; reason: string }[] } {
  if (!/^[\w-]+$/u.test(input.batch) || !input.captain.trim() || !Number.isInteger(input.places) || input.places < 1) throw new Error('invalid batch, captain or places');
  const files: Record<string, string[]> = {}, landed: Record<string, string[]> = {}, omitted: { cell: string; reason: string }[] = [], names: string[] = [];
  const onMain = landings(input.repo, input.base); if (!onMain) throw new Error('the history of the start commit could not be read');
  const foundByEvidence = new Map<string, NonNullable<ReturnType<typeof landedFiles>>>(), patchByCommit = new Map<string, string>();
  for (const name of new Set(input.names)) {
    if (input.busy.includes(name)) { omitted.push({ cell: name, reason: 'being measured' }); continue; }
    const evidence = input.evidenceOf(name) ?? '', found = foundByEvidence.get(evidence) ?? landedFiles(input.repo, input.base, evidence, onMain); if (found) foundByEvidence.set(evidence, found);
    if (found?.files.length) { files[name] = found.files; landed[name] = found.commits; }
    names.push(name);
  }
  const first = makePieces(names, input.locked, files, undefined, undefined, input.now); omitted.push(...first.omitted);
  const eligible = first.pieces.flat(), stored = storedParts(input.repo, input.stateRoot, input.base, eligible);
  const remaining = eligible.filter(c => {
    const promises = c.parts.filter(p => p.kind === 'promise');
    const records = stored.filter(s => s.cell === c.cell);
    if (promises.length && promises.every(p => records.some(s => s.row === p.row && s.part === p.part))) {
      omitted.push({ cell: c.cell, reason: `already measured: ${records.filter(r => r.without === 'red').length} red, ${records.filter(r => r.without !== 'red').length} not red` }); return false;
    }
    return true;
  });
  const patches: Record<string, string[]> = {};
  const ask = (locked: readonly LockedCell[], n: number): WorkEnvelope => ({ schema: 'grid-envelope@1', kind: 'green-measure', do: `Measure locked cells in piece ${n}.`, verb: 'make', gives: 'code', done: [{ id: 'D1', text: 'Each locked part is accounted for by a scene or a reason.' }], inputs: [], write: ['src/ux-sim'], skills: [], brain: 'standard', limits: { minutes: 120, gb: 4, tries: 2 }, result: 'commit', never: ['Change no product file.'], ask: 'run-doctor',
    measurement: { locked, patches: Object.fromEntries(locked.map(c => [c.cell, patches[c.cell] ?? []])), stored: stored.filter(s => locked.some(c => c.cell === s.cell)) } });
  const errors = (e: WorkEnvelope): string | null => { const r = parseEnvelope(e); return r.ok ? null : redactSecretText(r.errors.join('; ')).slice(0, 300); };
  // Each cell is looked at alone first, so one that no envelope may carry does not hold the others.
  const fit = remaining.filter(c => {
    patches[c.cell] = (landed[c.cell] ?? []).map(commit => { const patch = patchByCommit.get(commit) ?? landedReversePatch(input.repo, input.base, commit); if (patch) patchByCommit.set(commit, patch); return patch; }).filter((p): p is string => p !== null);
    if (!errors(ask([c], 1))) return true;
    // A patch is a help only: without it the body looks for the lines itself.
    patches[c.cell] = [];
    const no = errors(ask([c], 1)); if (no) omitted.push({ cell: c.cell, reason: `an envelope may not carry it: ${no}` });
    return !no;
  });
  const envelopes = makePieces(fit.map(c => c.cell), fit, files).pieces.map((locked, index) => {
    const envelope = ask(locked, index + 1), no = errors(envelope); if (no) throw new Error(`invalid piece ${index + 1}: ${no}`);
    return envelope;
  });
  return { chunk: { batch: input.batch, captain: input.captain, base: input.base, places: input.places, tries: 2, envelopes }, omitted };
}

/** The four files of a scene. `eln sim new` writes them in small letters; older ones stand under the id as it is written. Asking only
 *  for the id made a piece give a file of main a second name in capitals, which a Mac or Windows checkout has no room for. */
const sceneFiles = (world: string, id: string): string[] => [...new Set([id, id.toLowerCase()])].flatMap(name => [`src/ux-sim/sim-world/${world}/${name}.ts`,
  `src/ux-sim/sim-world/${world}/${name}.sim.test.ts`, `src/ux-sim/worlds/packs/${world}/${name}.yaml`, `src/ux-sim/worlds/expect/${world}/${name}.json`]);

export const PROPOSAL_PATH = 'src/ux-sim/green-measure-proposal.json';
/** Only the committed proposal is evidence. Nothing outside the scenes tree may change. */
export function measureCommittedPiece(repo: string, stateRoot: string, base: string, commit: string, spec: NonNullable<WorkEnvelope['measurement']>, ports: MeasurePorts) {
  const run = (...args: string[]) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
    if (result.status !== 0) throw new Error('cannot read the body commit');
    return result.stdout;
  };
  if (!/^[0-9a-f]{40}$/u.test(base) || !/^[0-9a-f]{40}$/u.test(commit)) throw new Error('expected full commit ids');
  run('merge-base', '--is-ancestor', base, commit);
  const paths = run('diff', '--name-only', '--no-renames', '-z', base, commit).split('\0').filter(Boolean);
  if (!paths.length || paths.some(path => !path.startsWith('src/ux-sim/') || isLandedProduct(path))) throw new Error('the body changed a product or non-scene file');
  const text = run('show', `${commit}:${PROPOSAL_PATH}`);
  if (redactSecretText(text) !== text) throw new Error('the proposal contains secret text');
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== 'object') throw new Error('invalid proposal');
  const data = raw as { rows?: Proposal[]; missing?: Unmeasured[] };
  if (!Array.isArray(data.rows) || !Array.isArray(data.missing) || data.rows.some(r => !r || typeof r.cell !== 'string' || typeof r.row !== 'string' || typeof r.text !== 'string' || typeof r.scene !== 'string' || !Array.isArray(r.parts) || r.parts.some(p => !p || typeof p.text !== 'string' || typeof p.patch !== 'string')) || data.missing.some(m => !m || typeof m.cell !== 'string' || typeof m.row !== 'string' || typeof m.part !== 'string' || typeof m.reason !== 'string')) throw new Error('invalid proposal rows or missing parts');
  const scenes = data.rows.map(r => /^(\w[\w-]*)\/(\w[\w-]*)$/u.exec(r.scene));
  if (scenes.some(scene => !scene)) throw new Error('invalid scene name');
  const allowed = new Set([PROPOSAL_PATH, ...scenes.flatMap(scene => sceneFiles(scene![1]!, scene![2]!))]);
  if (paths.some(path => !allowed.has(path))) throw new Error('the body changed a file outside its scenes');
  for (const path of paths) if (!/^100(?:644|755) blob /u.test(run('ls-tree', commit, '--', path))) throw new Error('a scene file is missing or not regular');
  const errors = checkParts(spec.locked, data.rows, data.missing, spec.stored);
  if (errors.length) throw new Error(redactSecretText(errors.join('; ')));
  const measured = measurePiece({ repo, stateRoot, commit, locked: spec.locked, proposals: data.rows, missing: data.missing, stored: spec.stored }, ports);
  return { ...measured, proposals: data.rows };
}

/** Run the blocking measurement outside the captain. flock is shared by all captains on this server. */
export async function measureInProcess(repo: string, stateRoot: string, base: string, commit: string, spec: NonNullable<WorkEnvelope['measurement']>, alive: () => boolean, beat: () => void, runner = new URL('../undo-records/measure.js', import.meta.url).href): Promise<ReturnType<typeof measureCommittedPiece>> {
  const folder = mkdtempSync(join(tmpdir(), 'grid-measuring-'));
  const module = new URL('./green-chunk.js', import.meta.url).href;
  const script = `import { measureCommittedPiece } from ${JSON.stringify(module)}; import { sceneRunner } from ${JSON.stringify(runner)}; const x = await Bun.stdin.json(); console.log(JSON.stringify(measureCommittedPiece(x.repo, x.stateRoot, x.base, x.commit, x.spec, { run: sceneRunner(x.dependencies) })));`;
  try {
    if (!alive()) throw new Error('lease ended');
    // A Mac has no flock: one captain there measures one piece after the other only by its own places.
    const lock = spawnSync('flock', ['--version'], { stdio: 'ignore' }).status === 0 ? ['flock', '-x', join(tmpdir(), 'grid-green-measure.lock')] : [];
    const [command, ...args] = [...lock, process.execPath, '-e', script];
    const child = spawn(command!, args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: folder } });
    let out = '', err = ''; child.stdout.on('data', data => { out += String(data); }); child.stderr.on('data', data => { err = (err + String(data)).slice(-2000); });
    const stop = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = setInterval(() => { if (!alive()) stop(); else beat(); }, 2000);
    const result = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify({ repo, stateRoot, base, commit, spec, dependencies: join(repo, 'node_modules') })); }).finally(() => clearInterval(timer));
    if (!alive()) throw new Error('lease ended');
    if (result !== 0) throw new Error(`measurement process failed: ${err}`);
    return JSON.parse(out) as ReturnType<typeof measureCommittedPiece>;
  } finally {
    for (const name of readdirSync(folder)) if (name.startsWith('undo-measure-')) spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', join(folder, name, 'checkout')], { stdio: 'ignore', timeout: 120_000 });
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Build a new commit from the base and only the scene files belonging to whole cells. */
export function wholeCommit(repo: string, base: string, commit: string, rows: readonly Proposal[], whole: readonly string[]): string {
  const chosen = rows.filter(row => whole.includes(row.cell));
  if (rows.some(row => !whole.includes(row.cell) && chosen.some(c => c.scene === row.scene))) throw new Error('whole and incomplete cells share a scene');
  const paths = new Set(chosen.flatMap(row => { const [world, id] = row.scene.split('/'); return sceneFiles(world!, id!); }));
  const dir = mkdtempSync(join(tmpdir(), 'grid-whole-')), env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index'), GIT_AUTHOR_NAME: 'grid captain', GIT_AUTHOR_EMAIL: 'captain@invalid', GIT_COMMITTER_NAME: 'grid captain', GIT_COMMITTER_EMAIL: 'captain@invalid' };
  const git = (args: string[], input?: string) => { const r = spawnSync('git', ['-C', repo, ...args], { env, input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }); if (r.status !== 0) throw new Error('cannot build whole-cell commit'); return r.stdout.trim(); };
  try {
    git(['read-tree', base]);
    const changed = git(['diff', '--name-only', '--no-renames', '-z', base, commit]).split('\0').filter(p => paths.has(p));
    for (const path of changed) { const entry = git(['ls-tree', commit, '--', path]), match = /^(100(?:644|755)) blob ([0-9a-f]{40})\t/u.exec(entry); if (!match) throw new Error('scene is not a regular file'); git(['update-index', '--add', '--cacheinfo', match[1]!, match[2]!, path]); }
    // The proposal stays out: every piece writes the same file, so the pieces would not fit on one branch, and it has no place on main. HQ keeps it (./carry-live.ts saveProposals).
    // The cells in the message make the commit of each piece its own, also when two of them add no file.
    return git(['commit-tree', git(['write-tree']), '-p', base, '-m', `Keep measured whole cells: ${whole.join(', ')}`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Select independently of proposal order, only once HQ has the commit. */
export function sampleCells(commit: string, cells: readonly string[], count: number): string[] {
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error('expected full commit id');
  if (!Number.isInteger(count) || count < 1) throw new Error('invalid sample size');
  return [...new Set(cells)].sort((a, b) => {
    const hash = (cell: string) => createHash('sha256').update(JSON.stringify([commit, cell])).digest('hex');
    return hash(a).localeCompare(hash(b)) || a.localeCompare(b);
  }).slice(0, count);
}
