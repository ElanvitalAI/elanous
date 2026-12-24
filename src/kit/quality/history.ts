import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readTestResults } from './junit-report.js';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 });
  if (result.status !== 0 || result.error) throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout.trim();
}

function repo(cwd: string) {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  const common = git(root, 'rev-parse', '--git-common-dir');
  return { root, common: resolve(root, common) };
}

function openStore(common: string): Database {
  const dir = join(common, 'elanous');
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'test-history.sqlite'), { create: true });
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, commit_id TEXT, recorded_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS results (run_id INTEGER NOT NULL REFERENCES runs(id), file TEXT NOT NULL, name TEXT NOT NULL,
      result TEXT NOT NULL CHECK(result IN ('passed','failed','skipped')), seconds REAL NOT NULL CHECK(seconds >= 0));
    CREATE INDEX IF NOT EXISTS results_test ON results(file, name, run_id);`);
  return db;
}

/** Run real Bun tests and atomically save the completed JUnit report. An interrupted run saves no partial record. */
export function runAndRecord(cwd: string, file: string): number {
  const { root, common } = repo(cwd);
  const path = resolve(cwd, file);
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Test file must be inside the repository');
  git(root, 'ls-files', '--error-unmatch', '--', rel);
  const before = git(root, 'rev-parse', 'HEAD');
  const cleanBefore = !git(root, 'status', '--porcelain', '--untracked-files=normal');
  const dir = mkdtempSync(join(tmpdir(), 'elanous-test-history-'));
  try {
    const report = join(dir, 'report.xml');
    const run = spawnSync(process.execPath, ['test', path, '--reporter=junit', `--reporter-outfile=${report}`], { cwd: root, encoding: 'utf8', timeout: 300_000 });
    if (run.stdout) process.stdout.write(run.stdout);
    if (run.stderr) process.stderr.write(run.stderr);
    if (run.error || (run.status !== 0 && run.status !== 1)) throw new Error(`Test run did not complete: ${run.error?.message ?? `exit ${run.status}`}`);
    const rows = readTestResults(report).map(row => {
      const reportPath = isAbsolute(row.file) ? row.file : resolve(root, row.file);
      const reportRel = relative(root, reportPath);
      if (!reportRel || reportRel === '..' || reportRel.startsWith(`..${sep}`) || isAbsolute(reportRel)) throw new Error(`Test report path outside repository: ${row.file}`);
      return { ...row, file: reportRel.split(sep).join('/') };
    });
    const after = git(root, 'rev-parse', 'HEAD');
    const cleanAfter = !git(root, 'status', '--porcelain', '--untracked-files=normal');
    const commit = cleanBefore && cleanAfter && before === after ? before : null;
    const db = openStore(common);
    try {
      db.transaction(() => {
        const id = db.query('INSERT INTO runs (commit_id, recorded_at) VALUES (?, ?)').run(commit, new Date().toISOString()).lastInsertRowid;
        const insert = db.query('INSERT INTO results (run_id, file, name, result, seconds) VALUES (?, ?, ?, ?, ?)');
        for (const row of rows) insert.run(id, row.file, row.name, row.result, row.seconds);
      })();
    } finally { db.close(); }
    if (!commit) console.error('Test history recorded with unknown commit: checkout changed or has uncommitted files');
    return run.status;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function showHistory(cwd: string, file: string, name: string, formerly?: string): string {
  const { root, common } = repo(cwd);
  const rel = relative(root, resolve(cwd, file));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Test file must be inside the repository');
  const db = openStore(common);
  try {
    const key = rel.split(sep).join('/');
    const shallow = git(root, 'rev-parse', '--is-shallow-repository') === 'true';
    const commits = git(root, 'log', '--first-parent', '--format=%H', 'HEAD').split('\n').filter(Boolean);
    // Follow only actual first-parent renames, stopping at the file's creation rather than
    // conflating an older, unrelated file that happened to use the same pathname.
    const paths = new Map<string, string>();
    let currentPath = key;
    for (let i = 0; i < commits.length; i++) {
      const commit = commits[i]!;
      if (!git(root, 'ls-tree', '--full-tree', commit, '--', currentPath)) break;
      paths.set(commit, currentPath);
      const parent = commits[i + 1];
      if (!parent) break;
      const changes = git(root, 'diff-tree', '-r', '-M', '--no-commit-id', '--name-status', '-z', parent, commit).split('\0');
      for (let j = 0; j < changes.length && changes[j];) {
        const status = changes[j++]!;
        const oldPath = changes[j++]!;
        if (status.startsWith('R') || status.startsWith('C')) {
          const newPath = changes[j++]!;
          if (status.startsWith('R') && newPath === currentPath) currentPath = oldPath;
        }
      }
    }
    type Row = { commit_id: string | null; file: string; name: string; recorded_at: string; result: string; seconds: number };
    const observations = db.query('SELECT runs.commit_id, results.file, results.name, runs.recorded_at, results.result, results.seconds FROM results JOIN runs ON runs.id = results.run_id WHERE results.name = ? OR results.name = ? ORDER BY runs.id DESC').all(name, formerly ?? name) as Row[];
    const relevant = observations.filter(row => row.commit_id ? paths.get(row.commit_id) === row.file : row.file === key && row.name === name);
    const byCommit = new Map<string, Set<string>>();
    const namesByCommit = new Map<string, Set<string>>();
    for (const row of relevant) {
      if (!row.commit_id) continue;
      const results = byCommit.get(row.commit_id) ?? new Set<string>();
      results.add(row.result); byCommit.set(row.commit_id, results);
      const names = namesByCommit.get(row.commit_id) ?? new Set<string>();
      names.add(row.name); namesByCommit.set(row.commit_id, names);
    }
    let first = shallow ? 'unknown (shallow repository)' : 'unknown (no complete failing history)';
    if (!shallow) for (const commit of [...paths.keys()].reverse()) {
      const seen = byCommit.get(commit);
      if (!seen || seen.has('skipped') || seen.size !== 1 || namesByCommit.get(commit)!.size !== 1) { first = `unknown (missing or inconsistent result at ${commit})`; break; }
      if (seen.has('failed')) { first = commit; break; }
    }
    return [`${key} > ${name}`, `first failing commit: ${first}`, ...relevant.slice(0, 50).map(row => `${row.recorded_at}\t${row.result}\t${row.seconds}s\t${row.commit_id ?? 'unknown'}`)].join('\n');
  } finally { db.close(); }
}

if (import.meta.main) {
  try {
    const [action, file, name, ...rest] = process.argv.slice(2);
    if (action === 'run' && file && !name) process.exitCode = runAndRecord(process.cwd(), file);
    else if (action === 'show' && file && name && (!rest.length || (rest.length === 2 && rest[0] === '--formerly' && rest[1]))) console.log(showHistory(process.cwd(), file, name, rest[1]));
    else throw new Error('Usage: bun src/kit/quality/history.ts run <test-file> | show <test-file> <test-name> [--formerly <previous-name>]');
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
