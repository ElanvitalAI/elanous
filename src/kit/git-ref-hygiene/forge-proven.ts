// FORGE-BRANCHES-PROVEN: a branch without a pull request goes only when git itself proves that main has its work. No score, no model: on 12-23 a model that
// read 418 of them called a note about two real defects «scratch». What is not proven stays and is counted.
//   in-main   its last commit is in main · no-change  it changes nothing since it parted from main
//   landed    every file it changed was, byte for byte, main's own at that path AFTER they parted (a branch that puts an old version back is not «landed»)
//   inside    its last commit is in the history of another branch, and that one is not deleted in this pass
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';

export interface Proof { why: 'in-main' | 'no-change' | 'landed' | 'inside'; by?: string }
export interface Proven { proofs: Map<string, Proof>; sensitive: Set<string>; missing: number }
export type ProveWork = (main: string, tips: { name: string; oid: string }[], others: string[]) => Promise<Proven>;

const PARALLEL = 4;

/** One git process, read line by line: the history of main is too long for one string. */
async function lines(repo: string, args: string[], timeoutMs: number, on: (line: string) => void, input?: string | Buffer, lazy = false): Promise<void> {
  const child = spawn('git', ['-c', 'core.quotePath=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args],
    { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(lazy ? {} : { GIT_NO_LAZY_FETCH: '1' }) } });
  let said = '';
  child.stderr.on('data', part => { said = (said + String(part)).slice(-2000); });
  child.stdin.on('error', () => { /* the exit code says it */ });
  child.stdin.end(input ?? '');
  const ended = new Promise<number | null>((done, fail) => { child.on('error', fail); child.on('close', done); });
  for await (const line of createInterface({ input: child.stdout })) on(line);
  const code = await ended;
  if (code !== 0) throw new Error(`git ${args[0]} left with ${code}: ${said.trim().split('\n').at(-1) ?? ''}`);
}

const text = async (repo: string, args: string[], ms: number, input?: string | Buffer): Promise<string[]> => { const out: string[] = []; await lines(repo, args, ms, l => out.push(l), input); return out; };

const present = async (repo: string, oids: string[], ms: number): Promise<Set<string>> =>
  new Set((await text(repo, ['cat-file', '--batch-check'], ms, `${oids.join('\n')}\n`)).filter(l => l.includes(' commit ')).map(l => l.slice(0, l.indexOf(' '))));

export function proveInRepo(repo: string, sensitive: string, timeoutMs: number): ProveWork {
  const guarded = new RegExp(sensitive, 'iu');
  return async (main, tips, others) => {
    const proofs = new Map<string, Proof>(), held = new Set<string>(), oids = [...new Set(tips.map(t => t.oid))];
    let here = await present(repo, [main, ...oids], timeoutMs);
    const away = [main, ...oids].filter(o => !here.has(o));
    // Commits and trees only: no file content is needed to compare versions.
    for (let i = 0; i < away.length; i += 100) await lines(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', 'origin', ...away.slice(i, i + 100)], timeoutMs, () => {}, undefined, true).catch(() => { /* gone since: counted below */ });
    if (away.length) here = await present(repo, [main, ...oids], timeoutMs);
    if (!here.has(main)) throw new Error('main of the forge is not here');
    const known = oids.filter(o => here.has(o));

    // What each one changed since it parted from main.
    const changed = new Map<string, { parted: number; files: string[] }>(), wanted = new Map<string, number>();
    const queue = [...known];
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let oid = queue.pop(); oid; oid = queue.pop()) {
        const bases = await text(repo, ['merge-base', '--all', main, oid], timeoutMs).catch(() => [] as string[]);
        if (bases.length !== 1) continue; // no common commit, or more than one: not proven
        if (bases[0] === oid) { proofs.set(oid, { why: 'in-main' }); continue; }
        const parted = Number((await text(repo, ['show', '-s', '--format=%ct', bases[0]!], timeoutMs))[0]), files: string[] = [];
        // `:old-mode new-mode old new status<TAB>path` → «path<TAB>new»; a removed file has the zero id
        for (const l of await text(repo, ['diff-tree', '-r', '--raw', '--no-renames', '--no-abbrev', bases[0]!, oid], timeoutMs)) { const [head, path] = l.split('\t') as [string, string]; files.push(`${path}\t${head.split(' ')[3]}`); }
        if (files.some(f => guarded.test(f.split('\t')[0]!))) held.add(oid);
        if (!files.length) proofs.set(oid, { why: 'no-change' });
        else { changed.set(oid, { parted, files }); for (const f of files) wanted.set(f, 0); }
      }
    }));
    // When main last got each of those versions.
    let at = 0;
    if (wanted.size) await lines(repo, ['log', '--first-parent', '-m', '--raw', '--no-renames', '--no-abbrev', '--format=%ct', main], timeoutMs, l => {
      if (l[0] !== ':') { if (l) at = Number(l); return; }
      const tab = l.indexOf('\t'), key = `${l.slice(tab + 1)}\t${l.slice(0, tab).split(' ')[3]}`, before = wanted.get(key);
      if (before !== undefined && at > before) wanted.set(key, at);
    });
    // History alone is not enough: main may have taken the branch's version and then replaced it.
    // Read the current tree as well, so an old version put back on a branch never counts as landed.
    const current = new Map<string, string>();
    if (wanted.size) for (const l of await text(repo, ['ls-tree', '-r', '--full-tree', main], timeoutMs)) {
      const tab = l.indexOf('\t'), head = l.slice(0, tab).split(' ');
      if (tab !== -1 && head[2]) current.set(l.slice(tab + 1), head[2]);
    }
    for (const [oid, { parted, files }] of changed) if (files.every(f => {
      const tab = f.indexOf('\t');
      return current.get(f.slice(0, tab)) === f.slice(tab + 1) && wanted.get(f)! > parted;
    })) proofs.set(oid, { why: 'landed' });

    // Inside another branch: walk down from the tips that nobody proved, so that no two of them can lean on each other.
    const elsewhere = new Set(others);
    for (const oid of known) if (!proofs.has(oid) && elsewhere.has(oid)) proofs.set(oid, { why: 'inside', by: oid }); // another name holds the same commit
    const left = new Set(known.filter(o => !proofs.has(o)));
    const from = [...new Set([...left, ...await present(repo, [...others, main], timeoutMs)])].filter(o => o !== main);
    if (left.size) {
      const parents = new Map<string, string[]>();
      await lines(repo, ['rev-list', '--parents', '--stdin'], timeoutMs, l => { const [oid, ...up] = l.split(' '); parents.set(oid!, up); }, `${[...from, `^${main}`].join('\n')}\n`);
      const by = new Map<string, string>();
      for (const top of from) {
        const walk = [...parents.get(top) ?? []], seen = new Set<string>();
        for (let oid = walk.pop(); oid; oid = walk.pop()) {
          if (seen.has(oid)) continue;
          seen.add(oid);
          if (left.has(oid)) by.set(oid, top);
          walk.push(...parents.get(oid) ?? []);
        }
      }
      // The one it leans on must stay: follow the chain to a tip that is in no other one.
      for (const oid of left) { let top = by.get(oid); while (top && by.has(top)) top = by.get(top); if (top) proofs.set(oid, { why: 'inside', by: top }); }
    }
    const kept = new Set(tips.filter(t => guarded.test(t.name)).map(t => t.oid));
    return { proofs, sensitive: new Set([...held, ...kept]), missing: oids.length - known.length };
  };
}

/** The way back: every commit and file version that only these branches have, in one pack, read back before anything is deleted. */
export async function saveInPack(repo: string, directory: string, name: string, main: string, oids: string[], timeoutMs: number): Promise<string> {
  const folder = join(directory, 'forge-branches-way-back'), file = join(folder, `${name}.pack`);
  mkdirSync(folder, { recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }, o = { cwd: repo, env, timeout: timeoutMs };
  // Not `--not main`: a commit already in main needs no saving, and an empty list makes an empty pack.
  // The HQ's clone has no old file contents: `print` marks those with «?», and pack-objects asks the forge for all of them at once.
  const list = (await text(repo, ['rev-list', '--objects', '--no-object-names', '--missing=print', '--stdin'], timeoutMs, `${[...oids, `^${main}`].join('\n')}\n`)).map(l => l.replace('?', ''));
  const pack = spawn('git', ['pack-objects', '--stdout', '-q'], { ...o, stdio: ['pipe', 'pipe', 'ignore'] });
  const ended = new Promise<number | null>((done, fail) => { pack.on('error', fail); pack.on('close', done); });
  pack.stdin.on('error', () => { /* the exit code says it */ });
  pack.stdin.end(list.map(l => `${l}\n`).join(''));
  await pipeline(pack.stdout, createWriteStream(file, { mode: 0o600 }));
  try {
    if (await ended !== 0) throw new Error('the pack was not written');
    await lines(repo, ['index-pack', file], timeoutMs, () => {}); // reads every object again
    const inside = new Set((await text(repo, ['show-index'], timeoutMs, readFileSync(file.replace(/pack$/u, 'idx')))).map(l => l.split(' ')[1]));
    const lost = list.filter(oid => !inside.has(oid));
    if (lost.length) throw new Error(`the pack lacks ${lost.length} objects`);
  } catch (error) { rmSync(file, { force: true }); throw error; }
  return file;
}
