// CHANGED-PR-KEEPS-THE-OPEN-LIST — A PR whose base or draft state changes is corrected in the shared list
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { invalidateOpenPrSnapshot, readOpenPrSnapshot, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const TARGET = { slug: 'acme/widget' } as const;
const T0 = Date.parse('2026-12-25T08:00:00.000Z');
const sha = (n: number): string => `${n.toString(16).padStart(2, '0')}`.repeat(20);

const makePr = (n: number, base = 'main', draft = false): PrInfo => ({
  number: n,
  head: sha(n),
  base,
  draft,
  state: 'OPEN',
  title: `PR ${n}`,
  author: 'tc',
  files: [`src/f${n}.ts`],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHANGED-PR-KEEPS-THE-OPEN-LIST',
    title: 'A PR whose base or draft state changes is corrected in the shared list',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'changed-pr-open-list-'));
      const stateRoot = join(root, 'state');
      const configDir = join(root, 'config');
      const seatState = join(root, 'seat-state');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(configDir, { recursive: true });
      mkdirSync(seatState, { recursive: true });

      const ghLog = join(root, 'gh-calls.log');
      const prsJson = join(root, 'prs.json');
      const filesByHeadJson = join(root, 'files-by-head.json');
      const landCmd = join(root, 'fake-land.sh');
      const fakeGh = join(root, 'fake-gh.ts');

      const initialPrs = [
        { number: 101, headRefOid: sha(101), headRefName: 'b101', baseRefName: 'feat-parent', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', isDraft: false, state: 'OPEN', title: 'PR 101', author: { login: 'tc' }, body: '', labels: [] },
        { number: 102, headRefOid: sha(102), headRefName: 'b102', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'PR 102', author: { login: 'tc' }, body: '', labels: [] },
        { number: 103, headRefOid: sha(103), headRefName: 'b103', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'PR 103', author: { login: 'tc' }, body: '', labels: [] },
      ];
      writeFileSync(prsJson, JSON.stringify(initialPrs));
      writeFileSync(filesByHeadJson, JSON.stringify({
        [sha(101)]: ['src/f101.ts'],
        [sha(102)]: ['src/f102.ts'],
        [sha(103)]: ['src/f103.ts'],
      }));
      writeFileSync(landCmd, '#!/bin/sh\nexit 0\n');
      chmodSync(landCmd, 0o755);

      const ghScript = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(readFileSync(${JSON.stringify(prsJson)}, 'utf8'));
  process.exit(0);
}
if (args[0] === 'api' && args[1] === 'graphql') {
  const qArg = args.find(a => a.startsWith('query=')) ?? '';
  const prs = JSON.parse(readFileSync(${JSON.stringify(prsJson)}, 'utf8'));
  const filesByHead = JSON.parse(readFileSync(${JSON.stringify(filesByHeadJson)}, 'utf8'));
  const repo: Record<string, unknown> = {};
  for (const m of qArg.matchAll(/p(\\d+): pullRequest/g)) {
    const p = prs.find((x: { number: number }) => x.number === Number(m[1]));
    if (p) {
      const paths: string[] = filesByHead[p.headRefOid] ?? ['src/f' + p.number + '.ts'];
      repo['p' + p.number] = { headRefOid: p.headRefOid, files: { nodes: paths.map(path => ({ path })), pageInfo: { hasNextPage: false } } };
    }
  }
  process.stdout.write(JSON.stringify({ data: { repository: repo } }));
  process.exit(0);
}
if (args[0] === 'pr' && (args[1] === 'edit' || args[1] === 'ready')) {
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
        const isReadCall = (a: string[]) => (a[0] === 'pr' && a[1] === 'list') || (a[0] === 'api' && a[1] === 'graphql');
        const clearGhCalls = () => writeFileSync(ghLog, '');

        // Initial population of the shared open PR list
        const initial = readOpenPrSnapshot(TARGET, snapDeps);
        if (initial.source !== 'fresh' || initial.prs.map(p => p.number).join(',') !== '101,102,103') {
          return simWorldFailure('initial-populate', JSON.stringify({ source: initial.source, prs: initial.prs.map(p => p.number) }));
        }

        const deps = defaultLandDeps({ stateRoot, mode: 'shadow', post: () => {}, record: () => {} });

        // C1a: Changing a PR's base updates only that PR in the shared list; other open PRs are read with 0 GitHub read calls
        clearGhCalls();
        nowMs += 1_000;
        const retargetRes = deps.retargetToMain?.(makePr(101, 'feat-parent'));
        if (!retargetRes?.ok) return simWorldFailure('retarget-failed', JSON.stringify(retargetRes));
        const afterBase = readOpenPrSnapshot(TARGET, snapDeps);
        const baseReadCalls = readGhCalls().filter(isReadCall);
        const row101AfterBase = afterBase.prs.find(p => p.number === 101);
        if (afterBase.source !== 'cache' || baseReadCalls.length !== 0 || afterBase.prs.map(p => p.number).join(',') !== '101,102,103' || row101AfterBase?.baseRefName !== 'main' || row101AfterBase?.mergeable !== undefined || row101AfterBase?.mergeStateStatus !== undefined) {
          return simWorldFailure('after-base-change', JSON.stringify({
            source: afterBase.source,
            readCalls: baseReadCalls,
            prs: afterBase.prs.map(p => p.number),
            base101: row101AfterBase?.baseRefName,
            mergeable101: row101AfterBase?.mergeable,
            mergeStateStatus101: row101AfterBase?.mergeStateStatus,
          }));
        }

        // C1b: Changing a PR's draft state updates only that PR in the shared list; other open PRs are read with 0 GitHub read calls
        clearGhCalls();
        nowMs += 1_000;
        const draftRes = deps.toDraft?.(makePr(102, 'main', false));
        if (!draftRes?.ok) return simWorldFailure('to-draft-failed', JSON.stringify(draftRes));
        const afterDraft = readOpenPrSnapshot(TARGET, snapDeps);
        const draftReadCalls = readGhCalls().filter(isReadCall);
        const row102AfterDraft = afterDraft.prs.find(p => p.number === 102);
        if (afterDraft.source !== 'cache' || draftReadCalls.length !== 0 || afterDraft.prs.map(p => p.number).join(',') !== '101,102,103' || row102AfterDraft?.isDraft !== true) {
          return simWorldFailure('after-draft-change', JSON.stringify({
            source: afterDraft.source,
            readCalls: draftReadCalls,
            prs: afterDraft.prs.map(p => p.number),
            draft102: row102AfterDraft?.isDraft,
          }));
        }

        // C1c: After a new head (without pre-read files), the PR's files are read again from GitHub
        clearGhCalls();
        nowMs += 1_000;
        const head103V2 = sha(203);
        const updatedPrs = initialPrs.map(p => (p.number === 103 ? { ...p, headRefOid: head103V2 } : p));
        writeFileSync(prsJson, JSON.stringify(updatedPrs));
        writeFileSync(filesByHeadJson, JSON.stringify({
          [sha(101)]: ['src/f101.ts'],
          [sha(102)]: ['src/f102.ts'],
          [head103V2]: ['src/f103-v2.ts'],
        }));
        invalidateOpenPrSnapshot(stateRoot, TARGET, { changed: { pr: 103, head: head103V2 } });
        const afterNewHead = readOpenPrSnapshot(TARGET, snapDeps);
        const headReadCalls = readGhCalls().filter(isReadCall);
        const row103AfterHead = afterNewHead.prs.find(p => p.number === 103);
        if (afterNewHead.source !== 'fresh' || headReadCalls.length < 2 || row103AfterHead?.headRefOid !== head103V2 || row103AfterHead?.files.map(f => f.path).join(',') !== 'src/f103-v2.ts') {
          return simWorldFailure('after-new-head', JSON.stringify({
            source: afterNewHead.source,
            readCalls: headReadCalls,
            head103: row103AfterHead?.headRefOid,
            files103: row103AfterHead?.files.map(f => f.path),
          }));
        }

        ctx.recorder.event('changed-pr-keeps-open-list', {
          afterBasePrs: afterBase.prs.map(p => p.number),
          base101: row101AfterBase?.baseRefName,
          afterDraftPrs: afterDraft.prs.map(p => p.number),
          draft102: row102AfterDraft?.isDraft,
          afterHeadSource: afterNewHead.source,
          files103: row103AfterHead?.files.map(f => f.path),
        });
        return { ok: true, note: 'base and draft changes keep shared open list without GitHub refresh; new head re-reads PR files' };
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
