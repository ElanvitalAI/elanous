// STALE-BASE-REVERT-SPLIT-FALSE-POSITIVE (OP 12-17 · replays #47518 «rc=11 STOP stale-base-revert rc=1» and #47428): a file the
// PR keeps, whose recent owner the branch already saw (owner ⊂ merge-base · main never touched the path after the branch point),
// lost lines only to the PR's own edits — while a couple of its lines also moved verbatim into new modules, which made the guard
// read the file as a «split» and refuse every edited line as «missing». Rule: there, only a value put BACK to what the owner
// replaced (a revert) or a YAML key path dropped out of an emptied file refuses. Real git throughout.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectStaleBaseRevert, type StaleRevertResult } from '../../../land-guard/stale-base-revert.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STALE-BASE-REVERT-SPLIT-FALSE-POSITIVE',
  title: 'A kept file edited by the PR is no stale revert when main never touched it after the branch point — reverts and dropped keys still refuse',
  async run(ctx) {
    const repo = (name: string) => {
      const dir = mkdtempSync(join(ctx.universeRoot, `${name}-`));
      const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
      const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
      const commit = (message: string, at?: string) => {
        git('add', '-A');
        execFileSync('git', ['-C', dir, '-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', message], { encoding: 'utf8', env: { ...process.env, ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}) } });
        return git('rev-parse', 'HEAD');
      };
      git('init', '-qb', 'main');
      return { git, write, commit, check: () => detectStaleBaseRevert(dir, 'main', 'pr') };
    };
    const verdicts: string[] = [];
    const expectRow = (name: string, r: StaleRevertResult, ok: boolean) => {
      ctx.recorder.event(name, { ok: r.ok, hits: r.hits, moved: r.moved });
      if (r.ok !== ok) verdicts.push(`${name}: ok=${r.ok} expected ${ok} · ${JSON.stringify(r.hits.map(h => [h.file, h.missing]))}`);
    };
    const body = Array.from({ length: 24 }, (_, i) => `  step${i}(context, options);`);

    // ① #47518 shape: actor.ts owned by a recent PR the branch already has; this PR edits two lines in place and moves three
    //    lines verbatim into two new modules (the «split» look). main never touches actor.ts again.
    {
      const r = repo('edit');
      r.write('actor.ts', 'export function run() {\n' + body.join('\n') + '\n}\n'); r.commit('base');
      r.write('actor.ts', 'export function run() {\n' + body.map(l => l.replace('options', 'opts')).join('\n') + '\n}\n'); r.commit('actor contract (#47473)');
      r.git('switch', '-qc', 'pr');
      const owned = body.map(l => l.replace('options', 'opts'));
      const kept = owned.filter((_, i) => i > 2).map((l, i) => (i < 2 ? l.replace('opts', 'opts, signal') : l));
      r.write('actor.ts', 'export function run() {\n' + kept.join('\n') + '\n}\n');
      r.write('pane-actor.ts', 'export function pane() {\n' + owned.slice(0, 2).join('\n') + '\n}\n');
      r.write('drive.ts', 'export function drive() {\n' + owned.slice(2, 3).join('\n') + '\n' + owned.slice(0, 1).join('\n') + '\n}\n');
      r.commit('pane actor (#47518)');
      r.git('switch', '-q', 'main'); r.write('other.ts', 'x\n'); r.commit('unrelated main work'); r.git('switch', '-q', 'pr');
      expectRow('fp-edit', r.check(), true);
    }
    // ② #47428 shape: a hot file split into two modules, two lines edited while moving; the file keeps a small re-export.
    {
      const r = repo('split-edit');
      r.write('pane.ts', 'export class Pane {\n' + body.join('\n') + '\n}\n'); r.commit('base');
      r.write('pane.ts', 'export class Pane {\n' + body.map(l => l.replace('context', 'ctx')).join('\n') + '\n}\n'); r.commit('pane context (#46005)');
      r.git('switch', '-qc', 'pr');
      const owned = body.map(l => l.replace('context', 'ctx'));
      const moved = owned.map((l, i) => (i === 5 || i === 17 ? l.replace('ctx', 'this.ctx') : l));
      r.write('pane.ts', "export { Pane } from './pane-tabs.js';\n");
      r.write('pane-tabs.ts', 'export class Pane {\n' + moved.slice(0, 12).join('\n') + '\n}\n');
      r.write('pane-session.ts', 'export function session() {\n' + moved.slice(12).join('\n') + '\n}\n');
      r.commit('split hot file (#47428)');
      expectRow('fp-split-edit', r.check(), true);
    }
    // ②b #47534 r1bf: a rename (git mv foo.ts → bar.ts) with one line of an OLD commit edited, plus an unrelated new test file of
    //    the same extension — git's rename pair is compared 1:1, never read as a two-destination split (no window bypass).
    {
      const r = repo('rename-edit');
      r.write('foo.ts', 'export function foo() {\n' + body.join('\n') + '\n}\n'); r.commit('old work (#8001)', '2026-10-01T00:00:00Z');
      r.git('switch', '-qc', 'pr');
      r.git('mv', 'foo.ts', 'bar.ts');
      r.write('bar.ts', 'export function foo() {\n' + body.map((l, i) => (i === 7 ? l.replace('options', 'options, signal') : l)).join('\n') + '\n}\n');
      r.write('bar.test.ts', "import { foo } from './bar.js';\n" + body.slice(0, 2).join('\n') + '\n');
      r.commit('rename foo → bar, one edit, a test');
      expectRow('rename-edit', r.check(), true);
    }
    // ②c #47534 r1d: the YAML source is KEPT, some keys move into two new files, and a remaining key only gets a new value —
    //    the edited key is still in the kept file: an edit, not a drop.
    {
      const r = repo('kept-yaml-edit');
      const keys = ['open', 'save', 'close', 'edit', 'undo', 'copy', 'paste', 'cut'];
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: old\n`).join('')); r.commit('base');
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: new\n`).join('')); r.commit('english (#9103)');
      r.git('switch', '-qc', 'pr');
      r.write('strings.yaml', 'en:\n' + keys.slice(0, 4).map(k => `  ${k}: ${k === 'open' ? 'Open…' : 'new'}\n`).join(''));
      r.write('menu-a.yaml', 'en:\n' + keys.slice(4, 6).map(k => `  ${k}: new\n`).join(''));
      r.write('menu-b.yaml', 'en:\n' + keys.slice(6).map(k => `  ${k}: new\n`).join(''));
      r.commit('move four keys, reword open');
      expectRow('kept-yaml-edit', r.check(), true);
    }
    // ③b #47534 r1e: same kept-source shape, but the remaining key is put BACK to its value before the owner commit — a revert
    //    inside the kept file is still a revert.
    {
      const r = repo('kept-yaml-rollback');
      const keys = ['open', 'save', 'close', 'edit', 'undo', 'copy', 'paste', 'cut'];
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: old\n`).join('')); r.commit('base');
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: new\n`).join('')); r.commit('english (#9104)');
      r.git('switch', '-qc', 'pr');
      r.write('strings.yaml', 'en:\n' + keys.slice(0, 4).map(k => `  ${k}: ${k === 'open' ? 'old' : 'new'}\n`).join(''));
      r.write('menu-a.yaml', 'en:\n' + keys.slice(4, 6).map(k => `  ${k}: new\n`).join(''));
      r.write('menu-b.yaml', 'en:\n' + keys.slice(6).map(k => `  ${k}: new\n`).join(''));
      r.commit('move four keys, open back to old');
      expectRow('kept-yaml-rollback', r.check(), false);
    }
    // ③ still a revert: same kept-file shape, but one edited line is put BACK to what the owner replaced.
    {
      const r = repo('rollback');
      r.write('actor.ts', 'export function run() {\n' + body.join('\n') + '\n}\n'); r.commit('base');
      r.write('actor.ts', 'export function run() {\n' + body.map(l => l.replace('options', 'opts')).join('\n') + '\n}\n'); r.commit('actor contract (#9101)');
      r.git('switch', '-qc', 'pr');
      const owned = body.map(l => l.replace('options', 'opts'));
      const kept = owned.filter((_, i) => i > 2).map((l, i) => (i === 0 ? body[3]! : l)); // step3 back to «options»
      r.write('actor.ts', 'export function run() {\n' + kept.join('\n') + '\n}\n');
      r.write('pane-actor.ts', 'export function pane() {\n' + owned.slice(0, 2).join('\n') + '\n' + body[3] + '\n}\n');
      r.write('drive.ts', 'export function drive() {\n' + owned.slice(2, 3).join('\n') + '\n}\n');
      r.commit('pane actor with a stale line');
      expectRow('rollback', r.check(), false);
    }
    // ④ still a loss: a YAML file emptied to a stub, one key path carried by no shard.
    {
      const r = repo('stub-drop');
      const keys = ['open', 'save', 'close', 'edit', 'undo', 'copy'];
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: old\n`).join('')); r.commit('base');
      r.write('strings.yaml', 'en:\n' + keys.map(k => `  ${k}: new\n`).join('')); r.commit('english (#9102)');
      r.git('switch', '-qc', 'pr');
      r.write('strings.yaml', 'shards: [a, b]\n');
      r.write('strings-a.yaml', 'en:\n' + keys.slice(0, 3).map(k => `  ${k}: new\n`).join(''));
      r.write('strings-b.yaml', 'en:\n' + keys.slice(3, -1).map(k => `  ${k}: new\n`).join(''));
      r.commit('split, copy dropped');
      expectRow('stub-drop', r.check(), false);
    }
    return verdicts.length ? { ok: false, reason: 'split false positive or lost refusal', diff: `rows ${verdicts.map(v => v.split(':')[0]).join(',')} — ${verdicts.join(' | ')}` } : { ok: true };
  },
}];
