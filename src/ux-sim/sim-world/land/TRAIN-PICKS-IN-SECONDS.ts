// TRAIN-PICKS-IN-SECONDS — 12-28 06:38 to 07:27 UTC: eight looks at the line took 1,832 s, the middle one 195 s. S: a look asks git 25 to 40 questions for
// each PR, one after the other. C: main moves with every landing and most of the questions name main, so the 40 that cannot board were read anew each time.
// A: what git says about fixed commits is kept; a diff against main is kept by its merge base. Holds, reviews, receipts and the policy are read each time.
// The scene drives the real readers on a bare repository with 40 PRs that must stay and 8 that are ready, and a git that takes its time.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localGitLatestPath, snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { clearHold, setHold } from '../../../land-graph/land-graph.js';
import { childResolve, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const READY = [1, 2, 3, 4, 5, 6, 7, 8], CLASH = Array.from({ length: 20 }, (_, i) => 11 + i), HELD = Array.from({ length: 20 }, (_, i) => 41 + i);
const ALL = [...READY, ...CLASH, ...HELD]; // 출처: the coordinator's order of 12-28 — 40 parked and 8 ready
const GIT_TAKES_SEC = 0.05; // 출처: 130 ms for one git process at headquarters under load, taken lower so that the scene stays short

/** `checkout`: the line is read from a checkout, as the train at headquarters does (`hq/latest`); without it from a bare repository. */
function world(root: string, checkout = false) {
  const dir = join(root, 'line'), state = join(dir, 'state'), work = join(dir, 'work'), repo = join(dir, 'repo.git'), seat = join(dir, 'seat'), bin = join(dir, 'bin'), log = join(dir, 'git.log');
  for (const p of [state, work, seat, bin]) mkdirSync(p, { recursive: true });
  const real = Bun.which('git')!;
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync(real, ['-C', cwd, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(work, 'init', '-q', '-b', 'main'); git(work, 'config', 'user.name', 'Sim'); git(work, 'config', 'user.email', 'sim@example.invalid');
  const commit = (files: Record<string, string>, message: string): string => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(work, f)), { recursive: true }); writeFileSync(join(work, f), text); }
    git(work, 'add', '.'); git(work, 'commit', '-qm', message); return git(work, 'rev-parse', 'HEAD');
  };
  const base = commit({ 'shared.md': 'one\n' }, 'base');
  let main = commit({ 'shared.md': 'main\n' }, 'main goes on');
  const heads = new Map<number, string>();
  const fileOf = (pr: number): string => CLASH.includes(pr) ? 'shared.md' : `src/car-${pr}.ts`;
  git(dir, 'init', '-q', ...(checkout ? [] : ['--bare']), 'repo.git'); git(repo, 'remote', 'add', 'origin', 'https://github.com/sim/train.git');
  const push = (): void => { git(work, 'push', '-q', '-f', repo, `${main}:refs/remotes/origin/main`, ...[...heads].map(([pr, head]) => `${head}:refs/remotes/origin/pr/${pr}`)); };
  const target = { slug: 'sim/train', cwd: repo };
  const publish = (): void => {
    push(); const now = Date.now();
    const prs = [...heads].map(([number, headRefOid]) => ({ number, headRefOid, headRefName: `car-${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `Car ${number}`, body: '', author: { login: 'sim' }, changedFiles: 1, files: [{ path: fileOf(number) }] }));
    mkdirSync(dirname(snapshotPath(state, target)), { recursive: true });
    writeFileSync(snapshotPath(state, target), JSON.stringify({ v: 1, slug: 'sim/train', fetchedAt: now, askedAt: now, prs, by: process.pid }));
    writeFileSync(localGitLatestPath(state, target), JSON.stringify({ v: 1, slug: 'sim/train', repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries(heads), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
  };
  const receipt = (pr: number): void => {
    const head = heads.get(pr)!, at = join(pregateLaneDir('PREGATE-GREEN', seat), `${pr}-${head.slice(0, 12)}-sim`), raw = ' 12 pass\n 0 fail\n';
    mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'focused.raw'), raw);
    const text = JSON.stringify({ pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/a.test.ts'], rawDir: at, security: { status: 'CLEAR', candidates: [], scanned: true }, steps: ['diff-check', 'focused', 'ratchet', 'changed-tsc'].map(name => ({ name, exit: 0 })), rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } });
    writeFileSync(join(at, 'receipt.json'), text); writeFileSync(join(at, 'SUMMARY.json'), JSON.stringify({ pr, head, host: 'sim', status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: join(at, 'receipt.json'), receiptSha256: createHash('sha256').update(text).digest('hex') }));
  };
  const car = (pr: number, text = `export const car = ${pr};\n`): void => { git(work, 'checkout', '-q', '--detach', heads.get(pr) ?? base); heads.set(pr, commit({ [fileOf(pr)]: text }, `car ${pr}`)); };
  for (const pr of ALL) { car(pr); receipt(pr); }
  publish();
  for (const pr of HELD) setHold(state, pr, 'sim hold', 'DIRECTOR');
  writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo, authors: { sim: 'sim' } } } }));
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nsleep ${GIT_TAKES_SEC}\nexec '${real}' "$@"\n`);
  for (const f of ['gh', 'git']) chmodSync(join(bin, f), 0o755);
  const policyFile = join(dir, 'policy.yaml'), policy = loadLandTrainPolicyFile(); writeFileSync(policyFile, policy);
  const reader = childResolve({ timeoutMs: 240_000, parts: () => 3, env: { HOME: dir, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seat, ELANOUS_LAND_TRAIN_POLICY: policyFile, LAND_TRAIN_REPO: repo, GH_REPO: 'sim/train', ELANOUS_GIT_READ_CACHE_DIR: join(dir, 'cache'), PATH: `${bin}:${process.env.PATH}`, NODE_ENV: 'test' } }); // 출처: train-keeps-one-reader-open.ts, longer for a slow git
  const asked = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  return {
    state, heads, car, receipt, publish, policyFile, policy, close: () => reader.close?.(),
    /** Main takes a file that no PR changes, as a landing beside them does. */
    land(files: Record<string, string>, message = 'a landing'): void { git(work, 'checkout', '-q', '--detach', main); main = commit(files, message); publish(); },
    async look(prs: readonly number[] = ALL) {
      const before = asked().length, at = performance.now(), r = await reader(prs), lines = asked().slice(before);
      return { waits: r.cars.filter(c => c.reviewRequired).map(c => c.pr), cars: r.cars.map(c => c.pr).sort((a, b) => a - b), heads: new Map(r.cars.map(c => [c.pr, c.head])), why: new Map(r.skipped.map(s => [s.pr, s.why])), git: lines.length, lines, ms: Math.round(performance.now() - at) };
    },
  };
}
export type Look = Awaited<ReturnType<ReturnType<typeof world>['look']>>;

/** What each PR of the line got, in words that do not name a commit. */
const answers = (l: Look): string => JSON.stringify([l.cars, [...l.why].sort((a, b) => a[0] - b[0])]);
const said = (l: Look): string => `${l.cars.length} cars, ${l.git} git, ${l.ms} ms`;

export const speedFromCheckout = (root: string) => speed(root, true);
export async function speed(root: string, checkout = false): Promise<{ errors: string[]; note: string }> {
  const w = world(root, checkout), errors: string[] = [], must = (ok: boolean, what: string): void => { if (!ok) errors.push(what); };
  try {
    const first = await w.look(), again = await w.look();
    w.land({ 'other.md': 'landed\n' });
    const moved = await w.look();
    const top = (l: Look): string => { const n = new Map<string, number>(); for (const x of l.lines) { const k = x.replace(/[0-9a-f]{40}/g, '#').replace(/^-C \S+ /, '').slice(0, 60); n.set(k, (n.get(k) ?? 0) + 1); } return [...n].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${v}x ${k}`).join(' | '); };
    must(first.cars.join() === READY.join(), `the eight ready ones board together: ${said(first)} ${JSON.stringify([...first.why].slice(0, 9))}`);
    must(CLASH.every(pr => /merge conflict/.test(first.why.get(pr) ?? '')) && HELD.every(pr => /^held/.test(first.why.get(pr) ?? '')), `the forty stay, each with its reason: ${JSON.stringify([...first.why].slice(0, 40))}`);
    must(answers(again) === answers(first), 'the same line gets the same answers');
    must(again.git <= ALL.length * 3, `nothing changed, and git is asked at most 3 times for a PR: ${said(again)}: ${top(again)}`); // 출처: measured on this branch, a third of what main asks
    must(answers(moved) === answers(first), `a landing beside them changes no answer: ${said(moved)}`);
    must(moved.git <= ALL.length * 6, `main moved, and git is asked at most 6 times for a PR: ${said(moved)}: ${top(moved)}`); // 출처: as above
    return { errors, note: `first ${said(first)}; again ${said(again)}; main moved ${said(moved)}` };
  } finally { w.close(); }
}

/** A kept answer never lets a PR ride: each change between two looks is seen by the next one. */
export async function edges(root: string): Promise<{ errors: string[]; note: string }> {
  const w = world(root), errors: string[] = [], must = (ok: boolean, what: string): void => { if (!ok) errors.push(what); };
  try {
    await w.look(READY); const warm = await w.look(READY);
    must(warm.cars.join() === READY.join(), `all ride before the changes: ${said(warm)} ${JSON.stringify([...warm.why])}`);
    setHold(w.state, 1, 'stop it', 'DIRECTOR');
    const reviews = join(w.state, 'review-results'), h2 = w.heads.get(2)!, wrong = 'the total is wrong'; mkdirSync(reviews, { recursive: true });
    writeFileSync(join(reviews, `pr-2-${h2.slice(0, 12)}.json`), JSON.stringify({ pr: 2, headCommit: h2, currentHeadCommit: h2, stale: false, reviewed: true, verdict: 'fail', reviewer: 'sim-reviewer', model: resourceFacts().review.primary, mustFix: [wrong], findings: [{ text: wrong, class: 'core' }], securityFindings: [], at: new Date().toISOString() }));
    w.car(3, 'export const car = 33;\n'); // a new head without a receipt of its own
    w.land({ 'src/car-4.ts': 'export const car = 44;\n' }); // main moves over the file of 4
    const l = await w.look(READY);
    must(!l.cars.includes(1) && /^held/.test(l.why.get(1) ?? ''), `a new hold stops 1: ${l.why.get(1)}`);
    must(!l.cars.includes(2) && /review/i.test(l.why.get(2) ?? ''), `a new FAIL review stops 2: ${l.why.get(2)}`);
    must(!l.cars.includes(3) && l.why.has(3), `a new head of 3 does not ride on the old receipt: ${l.heads.get(3)}`);
    must(!l.cars.includes(4) && /merge conflict/.test(l.why.get(4) ?? ''), `a main that clashes stops 4: ${l.why.get(4)}`);
    must(l.cars.join() === '5,6,7,8', `the others still ride: ${l.cars.join()} ${JSON.stringify([...l.why])}`);
    writeFileSync(w.policyFile, w.policy.replace(/destructive_migration: [^\n]+/, () => "destructive_migration: '^src/car-5\\.ts$'"));
    const p = await w.look(READY);
    must(!l.waits.includes(5) && p.waits.includes(5), `a changed policy asks a review of 5 before it boards: ${JSON.stringify([l.waits, p.waits])}`);
    writeFileSync(w.policyFile, w.policy); clearHold(w.state, 1);
    const back = await w.look(READY);
    must([1, 5, 6, 7, 8].every(pr => back.cars.includes(pr) && !back.waits.includes(pr)), `they ride again when hold and policy are taken back: ${back.cars.join()} ${JSON.stringify([...back.why])}`);
    return { errors, note: `${said(warm)}; after four changes ${said(l)}` };
  } finally { w.close(); }
}

const scene = (id: string, title: string, run: typeof edges): SimWorldScenario => ({
  id, title, async run(ctx) {
    const { errors, note } = await run(ctx.universeRoot);
    ctx.recorder.event('train.picks-in-seconds', { note, errors });
    return errors.length ? simWorldFailure(errors.join('\n'), note) : { ok: true };
  },
});
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('TRAIN-PICKS-IN-SECONDS', 'A line of 40 that stay and 8 that are ready is read again without asking git the same things', speed),
  scene('TRAIN-PICKS-IN-SECONDS-FROM-A-CHECKOUT', 'The same line read from a checkout, as the train at headquarters reads it', speedFromCheckout),
  scene('TRAIN-PICKS-IN-SECONDS-NEVER-STALE', 'A new hold, review, head, main or policy between two looks is seen by the next look', edges),
];
