// GUARDS-ASK-GITHUB-ONCE — 12-28: the guards of one landing take 120 s in the middle, and three of them ask GitHub the same: the head of the PR, main, both
// fetched, 6 s each time. The scene runs the real steps of graphs/ops/direct-land.yaml on real repositories and counts what goes over the network.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), PR = 7, SLUG = 'sim/guards';
interface Step { id: string; with?: { run?: string } }

function world(root: string) {
  const dir = join(root, 'guards'), forge = join(dir, 'forge.git'), here = join(dir, 'here'), state = join(dir, 'state'), run = join(dir, 'run'), bin = join(dir, 'bin'), log = join(dir, 'git.log');
  for (const p of [here, state, run, bin]) mkdirSync(p, { recursive: true });
  const real = Bun.which('git')!;
  const git = (cwd: string, ...args: string[]): string => { const r = spawnSync(real, ['-C', cwd, ...args], { encoding: 'utf8' }); if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  git(dir, 'init', '-q', '--bare', 'forge.git'); git(here, 'init', '-q', '-b', 'main'); git(here, 'config', 'user.name', 'Sim'); git(here, 'config', 'user.email', 'sim@example.invalid'); git(here, 'remote', 'add', 'origin', forge);
  const commit = (file: string, text: string, message: string): string => { writeFileSync(join(here, file), text); git(here, 'add', '.'); git(here, 'commit', '-qm', message); return git(here, 'rev-parse', 'HEAD'); };
  const main = commit('a.ts', 'export const a = 1;\n', 'base'); git(here, 'push', '-q', 'origin', 'main'); git(here, 'fetch', '-q', 'origin');
  const change = (text: string): string => { git(here, 'checkout', '-q', '--detach', main); const head = commit('b.ts', text, 'a change'); git(here, 'push', '-q', '-f', 'origin', `${head}:refs/pull/${PR}/head`); return head; };
  const head = change('export const b = 1;\n');
  const file = snapshotPath(state, { slug: SLUG, cwd: here }); mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, slug: SLUG, fetchedAt: Date.now(), askedAt: Date.now(), by: process.pid, prs: [{ number: PR, headRefOid: head, headRefName: 'b', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'Add b', body: 'It adds b.' }] }));
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`); chmodSync(join(bin, 'git'), 0o755);
  writeFileSync(join(run, 'main'), main); symlinkSync(REPO, join(run, 'main-src'));
  const steps = (parse(readFileSync(join(REPO, 'graphs/ops/direct-land.yaml'), 'utf8')) as { nodes: Step[] }).nodes;
  return {
    run, head, change,
    step(id: string, asked = head) {
      rmSync(log, { force: true });
      const r = spawnSync('bash', ['-c', steps.find(s => s.id === id)!.with!.run!], { cwd: here, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: dir, GH_REPO: SLUG,
        ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', OPS_STATE_ROOT: state, OPS_RUNTIME: REPO, OPS_RUN_DIR: run, OPS_IN_PR: String(PR), OPS_IN_HEAD: asked } });
      const net = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => /(^| )(ls-remote|fetch) /.test(l)).length : 0;
      return { rc: r.status, net, text: `${r.stdout}${r.stderr}`.slice(0, 600) };
    },
  };
}

export async function guards(root: string): Promise<{ errors: string[]; note: string }> {
  const w = world(root), errors: string[] = [], must = (ok: boolean, what: string): void => { if (!ok) errors.push(what); };
  const GUARDS = ['base-main', 'stale-base-revert', 'squash-message'], round = GUARDS.map(id => ({ id, ...w.step(id) })), net = round.reduce((n, r) => n + r.net, 0);
  must(round.every(r => r.rc === 0), `each guard passes: ${JSON.stringify(round)}`);
  must(readFileSync(join(w.run, 'squash', 'subject'), 'utf8').trim() === `Add b (#${PR})`, 'the message on main has the title of the PR');
  must(readFileSync(join(w.run, 'pr-body.md'), 'utf8').includes('It adds b.'), 'the stale-base guard reads the body of the PR');
  must(round[0]!.net === 2 && net === 2, `GitHub is asked by the first guard alone: ${round.map(r => `${r.id} ${r.net}`).join(', ')}`);
  // the note is of one head: for another one the guards ask, and the PR that moved is stopped by the first of them
  const next = w.change('export const b = 2;\n');
  const other = w.step('stale-base-revert', next); must(other.rc === 0 && other.net === 2, `another head is asked for anew: ${JSON.stringify(other)}`);
  const moved = w.step('base-main'); must(moved.rc === 7 && /head moved/.test(moved.text), `a head that moved stops the landing: ${JSON.stringify(moved)}`);
  must(w.step('stale-base-revert').rc === 3, 'after that no older note lets the next guard pass');
  // a note cut short is no answer
  must(w.step('base-main', next).rc === 0, 'the new head passes'); writeFileSync(join(w.run, 'pr-meta.json'), '{"ok":true,"pr":7');
  const cut = w.step('squash-message', next); must(cut.rc === 0 && cut.net === 2, `a note cut short is asked anew: ${JSON.stringify(cut)}`);
  return { errors, note: `${net} network questions for three guards` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDS-ASK-GITHUB-ONCE', title: 'The guards of one landing ask GitHub once about its head and main; a moved head and a broken note are still seen',
  async run(ctx) {
    const { errors, note } = await guards(ctx.universeRoot);
    ctx.recorder.event('train.guards-ask-once', { note, errors });
    return errors.length ? simWorldFailure(errors.join('\n'), note) : { ok: true };
  },
}];
