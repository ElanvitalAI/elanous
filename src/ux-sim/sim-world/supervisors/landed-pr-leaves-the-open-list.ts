// LANDED-PR-LEAVES-THE-OPEN-LIST — A landed or closed PR leaves the shared open list; the rest of the list stays
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { invalidateOpenPrSnapshot, readOpenPrSnapshot, snapshotPath, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { PrInfo, Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const TARGET = { slug: 'acme/widget' } as const;
const T0 = Date.parse('2026-12-23T07:00:00.000Z');

const makePr = (n: number): PrInfo => ({
  number: n,
  head: `${n.toString(16).padStart(2, '0')}`.repeat(20),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `PR ${n}`,
  author: 'tc',
  files: [`src/f${n}.ts`],
});

const makeReceipt = (pr: PrInfo, dir: string): Receipt => ({
  head: pr.head,
  host: 'sim-host',
  focused: [],
  rawDir: '',
  dir,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LANDED-PR-LEAVES-THE-OPEN-LIST',
    title: 'A landed or closed PR leaves the shared open list; the rest of the list stays',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'landed-pr-open-list-'));
      const stateRoot = join(root, 'state');
      const configDir = join(root, 'config');
      const seatState = join(root, 'seat-state');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(configDir, { recursive: true });
      mkdirSync(seatState, { recursive: true });

      const ghLog = join(root, 'gh-calls.log');
      const ghFailFlag = join(root, 'gh-fail');
      const prsJson = join(root, 'prs.json');
      const landCmd = join(root, 'fake-land.sh');
      const fakeGh = join(root, 'fake-gh.ts');

      const initialPrs = [101, 102, 103].map(n => ({
        number: n,
        headRefOid: `${n.toString(16).padStart(2, '0')}`.repeat(20),
        headRefName: `b${n}`,
        baseRefName: 'main',
        isDraft: false,
        state: 'OPEN',
        title: `PR ${n}`,
        author: { login: 'tc' },
        body: '',
        labels: [],
      }));
      writeFileSync(prsJson, JSON.stringify(initialPrs));
      writeFileSync(landCmd, '#!/bin/sh\nexit 0\n');
      chmodSync(landCmd, 0o755);

      const ghScript = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
if (existsSync(${JSON.stringify(ghFailFlag)}) && (args[0] === 'pr' && args[1] === 'list' || args[0] === 'api')) {
  console.error('HTTP 502 Bad Gateway');
  process.exit(1);
}
if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(readFileSync(${JSON.stringify(prsJson)}, 'utf8'));
  process.exit(0);
}
if (args[0] === 'api' && args[1] === 'graphql') {
  const qArg = args.find(a => a.startsWith('query=')) ?? '';
  const prs = JSON.parse(readFileSync(${JSON.stringify(prsJson)}, 'utf8'));
  const repo: Record<string, unknown> = {};
  for (const m of qArg.matchAll(/p(\\d+): pullRequest/g)) {
    const p = prs.find((x: { number: number }) => x.number === Number(m[1]));
    if (p) repo['p' + p.number] = { headRefOid: p.headRefOid, files: { nodes: [{ path: 'src/f' + p.number + '.ts' }], pageInfo: { hasNextPage: false } } };
  }
  process.stdout.write(JSON.stringify({ data: { repository: repo } }));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'close') {
  process.exit(0);
}
if (args[0] === 'api' && args[1] === '-X' && args[2] === 'POST' && /\\/issues\\/\\d+\\/comments$/.test(args[3] ?? '')) {
  process.exit(0);
}
if (args[0] === 'api' && args[1] === '-X' && args[2] === 'PATCH' && /\\/pulls\\/\\d+$/.test(args[3] ?? '') && args.includes('state=closed')) {
  process.exit(0);
}
console.error('unexpected gh args: ' + args.join(' '));
process.exit(1);
`;
      writeFileSync(fakeGh, ghScript);
      chmodSync(fakeGh, 0o755);
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({ land: { graph: { landCmd } } }));

      const savedEnv = {
        LAND_GRAPH_GH: process.env.LAND_GRAPH_GH,
        GH_REPO: process.env.GH_REPO,
        ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE,
        HOME: process.env.HOME,
      };
      try {
        process.env.LAND_GRAPH_GH = fakeGh;
        process.env.GH_REPO = TARGET.slug;
        process.env.ELANOUS_SEAT_STATE = seatState;
        process.env.HOME = root;
        setElanousConfigDir(configDir);

        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));
        let nowMs = T0;
        const runGh = (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): SnapshotRun => {
          const r = spawnSync(fakeGh, args, { cwd: opts.cwd, env: opts.env ?? process.env, timeout: opts.timeoutMs, encoding: 'utf8' });
          return { ok: r.status === 0, exitCode: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        };
        const snapDeps = { stateRoot, now: () => nowMs, policy, run: runGh, sleep: () => {} };
        const readGhCalls = (): string[][] => {
          try { return readFileSync(ghLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as string[]); } catch { return []; }
        };
        const clearGhCalls = () => writeFileSync(ghLog, '');

        // Initial population of the shared open PR list
        const initial = readOpenPrSnapshot(TARGET, snapDeps);
        if (initial.source !== 'fresh' || initial.prs.map(p => p.number).join(',') !== '101,102,103') {
          return simWorldFailure('initial-populate', JSON.stringify({ source: initial.source, prs: initial.prs.map(p => p.number) }));
        }

        const deps = defaultLandDeps({ stateRoot, mode: 'shadow', post: () => {}, record: () => {} });

        // W1 / C1: Landing a known PR removes only that PR; next read uses shared list with 0 GitHub calls
        clearGhCalls();
        nowMs += 1_000;
        const pr101 = makePr(101);
        const receiptDir = join(root, 'receipt-101');
        mkdirSync(receiptDir, { recursive: true });
        const landRes = await deps.land(pr101, makeReceipt(pr101, receiptDir), 'sim-land');
        if (landRes.rc !== 0) return simWorldFailure('land-failed', JSON.stringify(landRes));
        const afterLand = readOpenPrSnapshot(TARGET, snapDeps);
        const landGhCalls = readGhCalls();
        // C1: After a landing the other open PRs are still read from the shared list without a call to GitHub, and the PR that left is not in it
        if (afterLand.source !== 'cache' || landGhCalls.length !== 0 || afterLand.prs.some(p => p.number === 101)) {
          return simWorldFailure('after-land-read', JSON.stringify({ source: afterLand.source, ghCalls: landGhCalls, prs: afterLand.prs.map(p => p.number) }));
        }
        // W1: Landing a known PR removes only that PR so the next read returns the remaining open PRs from the shared list
        if (afterLand.prs.map(p => p.number).join(',') !== '102,103') {
          return simWorldFailure('after-land-remaining', JSON.stringify({ prs: afterLand.prs.map(p => p.number) }));
        }

        // W2: Closing a known PR removes only that PR; next read uses shared list with 0 GitHub read calls
        clearGhCalls();
        nowMs += 1_000;
        const pr102 = makePr(102);
        const closeRes = deps.closePr?.(pr102, 'sim-close');
        if (!closeRes?.ok) return simWorldFailure('close-failed', JSON.stringify(closeRes));
        const afterClose = readOpenPrSnapshot(TARGET, snapDeps);
        const isCloseWriteCall = (a: string[]) =>
          (a[0] === 'pr' && a[1] === 'close')
          || (a[0] === 'api' && a[1] === '-X' && a[2] === 'POST' && /\/issues\/\d+\/comments$/.test(a[3] ?? ''))
          || (a[0] === 'api' && a[1] === '-X' && a[2] === 'PATCH' && /\/pulls\/\d+$/.test(a[3] ?? '') && a.includes('state=closed'));
        const closeWrites = readGhCalls().filter(a => isCloseWriteCall(a));
        if (!closeWrites.some(a => a[0] === 'api' && a[1] === '-X' && a[2] === 'PATCH' && a[3] === 'repos/acme/widget/pulls/102' && a.includes('state=closed'))) {
          return simWorldFailure('close-write-missing', JSON.stringify(closeWrites));
        }
        const closeReadCalls = readGhCalls().filter(a => !isCloseWriteCall(a));
        if (afterClose.source !== 'cache' || closeReadCalls.length !== 0 || afterClose.prs.map(p => p.number).join(',') !== '103') {
          return simWorldFailure('after-close-read', JSON.stringify({ source: afterClose.source, readCalls: closeReadCalls, prs: afterClose.prs.map(p => p.number) }));
        }

        // W3: Full invalidation (new head pushed or unknown PR) drops snapshot so next read calls GitHub
        clearGhCalls();
        nowMs += 1_000;
        invalidateOpenPrSnapshot(stateRoot, TARGET);
        const afterInvalidation = readOpenPrSnapshot(TARGET, snapDeps);
        const invCalls = readGhCalls();
        if (afterInvalidation.source !== 'fresh' || invCalls.length === 0) {
          return simWorldFailure('after-full-invalidation', JSON.stringify({ source: afterInvalidation.source, ghCalls: invCalls }));
        }

        // W4a: Unreadable/corrupt snapshot falls back to GitHub and does not return stale entries
        clearGhCalls();
        nowMs += 1_000;
        writeFileSync(snapshotPath(stateRoot, TARGET), '{corrupt json');
        invalidateOpenPrSnapshot(stateRoot, TARGET, { leftPr: 103 });
        const afterCorrupt = readOpenPrSnapshot(TARGET, snapDeps);
        if (afterCorrupt.source !== 'fresh' || readGhCalls().length === 0) {
          return simWorldFailure('after-corrupt-fallback', JSON.stringify({ source: afterCorrupt.source, ghCalls: readGhCalls() }));
        }

        // W4b: When GitHub read fails after invalidation, reader does not return stale entries and surfaces failure
        nowMs += 1_000;
        invalidateOpenPrSnapshot(stateRoot, TARGET);
        writeFileSync(ghFailFlag, '1');
        let surfacedError = false;
        try {
          readOpenPrSnapshot(TARGET, snapDeps);
        } catch (err) {
          surfacedError = String(err).includes('HTTP 502 Bad Gateway');
        }
        if (!surfacedError) return simWorldFailure('gh-failure-not-surfaced', 'expected readOpenPrSnapshot to throw');

        ctx.recorder.event('landed-pr-leaves-open-list', {
          afterLandPrs: afterLand.prs.map(p => p.number),
          afterClosePrs: afterClose.prs.map(p => p.number),
          afterInvalidationSource: afterInvalidation.source,
          afterCorruptSource: afterCorrupt.source,
          surfacedError,
        });
        return { ok: true, note: 'landed and closed PRs leave shared open list without GitHub refresh; full invalidation and error paths verified' };
      } finally {
        resetElanousConfigDir();
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
