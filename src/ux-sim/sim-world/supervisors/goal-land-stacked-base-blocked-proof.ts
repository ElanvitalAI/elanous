// Intake evidence: a real git ancestry and the real train resolver, with GitHub and review faked.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-STACKED-BASE-BLOCKED-PROOF', title: 'Blocked stacked base at train intake',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'main', '--allow-empty');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    writeFileSync(join(repo, 'base.txt'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'child.txt'), 'child'); git('add', '.'); git('commit', '-qm', 'child');
    const head = git('rev-parse', 'HEAD'); const now = Date.now();
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo }); mkdirSync(dirname(snapshot), { recursive: true });
    const pushed = (own: string) => writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 46507: own, 46519: head }, lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 })); pushed(base);
    const paths: LivePaths = { stateRoot: root, seatState: root, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const parent: PrInfo = { number: 46507, head: base, base: 'main', state: 'OPEN', draft: false, title: 'Base', author: 'sim', files: ['base.txt'] };
    const child: PrInfo = { number: 46519, head, base: 'main', state: 'OPEN', draft: false, title: 'Child', author: 'sim', files: ['child.txt'] };
    let blocked = true, reviewClass = 'review-fail', failList = false, more: PrInfo[] = [], asks = child;
    const d = { stateRoot: root, now: () => new Date(now), prNow: async () => asks, listPrs: async () => { if (failList) throw new Error('unreadable'); return [parent, child, ...more]; },
      receipt: (_n: number, h: string) => ({ dir: join(root, 'green'), head: h, host: 'sim', focused: [], rawDir: root }),
      reviewHold: (p: PrInfo) => p.number === 46507 && blocked ? { admit: false, cls: reviewClass, why: 'must fix' } : { admit: true, via: 'clear' },
    } as unknown as LandDeps;
    const resolve = () => resolveCars([46519], paths, d);
    const first = await resolve(); ctx.recorder.event('blocked', { skipped: first.skipped });
    if (first.skipped[0]?.why !== 'stacked on blocked base PR46507' || first.cars.length !== 0) return simWorldFailure(`C1 intake: expected blocked base, got ${JSON.stringify(first)}`);
    reviewClass = 'review-required';
    if ((await resolve()).skipped[0]?.why !== 'stacked on blocked base PR46507') return simWorldFailure('C1 review hold not blocked');
    blocked = false; parent.draft = true;
    if ((await resolve()).skipped[0]?.why !== 'stacked on blocked base PR46507') return simWorldFailure('C1 draft not blocked');
    parent.draft = false;
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'holds.json'), JSON.stringify({ 46507: { reason: 'manual hold', by: 'OP' } }));
    if ((await resolve()).skipped[0]?.why !== 'stacked on blocked base PR46507') return simWorldFailure('C1 held base not blocked');
    writeFileSync(join(root, 'land-graph', 'holds.json'), '{}');
    blocked = true; git('checkout', '-q', '--detach', base);
    writeFileSync(join(repo, 'later.txt'), 'later'); git('add', '.'); git('commit', '-qm', 'base advanced');
    parent.head = git('rev-parse', 'HEAD');
    if ((await resolve()).skipped[0]?.why !== 'stacked on blocked base PR46507') return simWorldFailure('C1 advanced base not blocked');
    // the base itself never waits for the draft that stands on it, nor for a younger one that shares a part of its commits
    const later = parent.head, alone = async (pr: PrInfo) => { asks = pr; pushed(parent.head); try { return await resolveCars([pr.number], paths, d); } finally { asks = child; } };
    blocked = false; child.draft = true; const beside = await alone(parent); parent.head = base; const under = await alone(parent); child.draft = false; blocked = true; parent.head = later;
    if (beside.cars[0]?.pr !== 46507 || under.cars[0]?.pr !== 46507) return simWorldFailure(`C1 the base waited for the draft on top of it: ${JSON.stringify({ beside, under })}`);
    // a list or a history that cannot be read holds nobody, and the ledger says so
    const said: Record<string, unknown>[] = [], heard = () => resolveCars([46519], paths, d, undefined, undefined, { ledger: e => { if (String(e.event).startsWith('train.stack-')) said.push(e); } });
    failList = true; const noList = await heard(); failList = false;
    git('update-ref', '-d', 'refs/remotes/origin/main'); await heard(); git('update-ref', 'refs/remotes/origin/main', main);
    if (noList.cars[0]?.pr !== 46519 || JSON.stringify(said.map(e => e.why)) !== JSON.stringify(['list of open PRs', 'commits of the open PRs'].map(w => `the ${w} could not be read: no PR waits for a base`))) return simWorldFailure(`C2 an unread base held the PR or was not named: ${JSON.stringify({ noList, said })}`);
    // one question to git for the whole pick, however many PRs are open
    const asked = join(root, 'asked'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), bin = join(root, 'bin'), path = process.env.PATH; mkdirSync(bin); writeFileSync(asked, '');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> ${asked}\nexec ${real} "$@"\n`, { mode: 0o755 });
    more = Array.from({ length: 200 }, (_, n) => ({ ...parent, number: 1000 + n, head: main })); said.length = 0;
    try { process.env.PATH = `${bin}:${path}`; await heard(); } finally { process.env.PATH = path; more = []; }
    const questions = readFileSync(asked, 'utf8').split('\n').filter(l => /--parents|--all|--is-ancestor/.test(l)).length;
    if (questions !== 1 || said[0]?.event !== 'train.stack-read' || said[0].open !== 202) return simWorldFailure(`C3 one pick over 202 open PRs asked git ${questions} times: ${JSON.stringify(said)}`);
    blocked = false;
    const clear = await resolve();
    if (clear.cars[0]?.pr !== 46519) return simWorldFailure(`E1 clear base: expected car 46519, got ${JSON.stringify(clear)}`);
    blocked = true; git('update-ref', 'refs/remotes/origin/main', base);
    const landed = await resolve();
    if (landed.cars[0]?.pr !== 46519) return simWorldFailure(`U1 landed base: expected car 46519, got ${JSON.stringify(landed)}`);
    return { ok: true };
  },
}];
