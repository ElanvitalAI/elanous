// GOAL-ONE-50271-PROOF — Rehearsal notes read live ledger and brain facts while writing graph runs, brain observations, and output only to rehearsal home.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { thisHost } from '../../../kit/brain-door/live.js';
import { cellKey } from '../../../kit/brain-door/ledger.js';
import { catalogCandidate } from '../../../kit/brain-door/live.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import { rehearsalSteps, type PlanOptions, type PlanPaths } from '../../../release-loop/release-graph-exec.js';
import { RELEASE_NOTES_ROLE } from '../../../release-loop/release-notes-brain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

function snapshotTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && statSync(full).isFile()) {
        out.set(relative(root, full), createHash('sha256').update(readFileSync(full)).digest('hex'));
      }
    }
  };
  walk(root);
  return out;
}

function collectFiles(root: string): string[] {
  return [...snapshotTree(root).keys()].sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50271-PROOF',
    title: 'Rehearsal notes read live ledger and brain facts while writing graph runs, brain observations, and output only to rehearsal home',
    async run(ctx) {
      const version = `0.4.${20 + ctx.seed}`;
      const prevVersion = `0.4.${19 + ctx.seed}`;
      const liveRoot = join(ctx.universeRoot, 'live-root');
      const rehearsalHome = join(ctx.universeRoot, 'rehearsal');
      const rehearsalInstance = join(rehearsalHome, 'instance');
      const prepDir = join(rehearsalHome, 'prep');
      const notesFile = join(rehearsalHome, 'notes.md');
      const repo = join(ctx.universeRoot, 'repo');
      const fakeHome = join(ctx.universeRoot, 'home');
      const fakeTmp = join(ctx.universeRoot, 'tmp');
      mkdirSync(liveRoot, { recursive: true });
      mkdirSync(rehearsalHome, { recursive: true });
      mkdirSync(fakeHome, { recursive: true });
      mkdirSync(fakeTmp, { recursive: true });
      mkdirSync(repo, { recursive: true });

      const clock = { rehearsalAt: '2026-12-22T13:00:00Z', cutAt: '2026-12-22T19:00:00Z', publishAt: '2026-12-22T21:00:00Z' };
      const notesStep = rehearsalSteps(version, clock, { notesFile, prepDir }, { repo, instanceRoot: liveRoot } as PlanOptions & PlanPaths).find(s => s.id === 'notes');
      if (!notesStep?.cmd) return simWorldFailure('missing-notes-step', 'rehearsalSteps did not produce a notes step');
      if (!notesStep.cmd.includes(`--config-dir ${rehearsalInstance}`) || notesStep.cmd.includes(`--config-dir ${liveRoot}`)) {
        return simWorldFailure('config-dir-leaked-to-live', `notes cmd reverted --config-dir to live root: ${notesStep.cmd}`);
      }
      if (!notesStep.cmd.includes(`ELANOUS_RELEASE_LIVE_READ_ROOT=${liveRoot}`)) {
        return simWorldFailure('missing-live-read-root', `notes cmd did not pass ELANOUS_RELEASE_LIVE_READ_ROOT=${liveRoot}: ${notesStep.cmd}`);
      }

      const gitEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: fakeHome,
        TMPDIR: fakeTmp,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Sim',
        GIT_AUTHOR_EMAIL: 'sim@example.invalid',
        GIT_COMMITTER_NAME: 'Sim',
        GIT_COMMITTER_EMAIL: 'sim@example.invalid',
      };
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv }).trim();
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'base');
      const baseSha = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'app.ts'), 'export const ok = true;\n');
      git('add', 'app.ts');
      git('commit', '-q', '-m', 'feat: keep rehearsal writes isolated');
      const cutSha = git('rev-parse', 'HEAD');

      // Seed the operating root with the previous release record and brain facts.
      mkdirSync(join(liveRoot, 'release', prevVersion), { recursive: true });
      writeFileSync(join(liveRoot, 'release', prevVersion, 'release.json'), JSON.stringify({
        version: prevVersion,
        publishedAt: '2026-12-22T00:00:00Z',
        sourceCommit: baseSha,
      }));

      const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!;
      const chain = policy.roles[RELEASE_NOTES_ROLE]!.order!.map(id => catalogCandidate(policy, id)!);
      const host = thisHost();
      const at = new Date().toISOString();
      const cells = [...new Map(chain.flatMap(c => (c.accounts.length ? c.accounts : [c.pool ?? '*']).map(account => [cellKey(host, c.provider, account), { provider: c.provider, account }] as const)))];
      const ledgerLines = cells.flatMap(([, c]) => [
        JSON.stringify({ event: 'brain-observed', at, by: 'sim', host, ...c, fact: 'signin', signedIn: true }),
        JSON.stringify({ event: 'brain-observed', at, by: 'sim', host, ...c, fact: 'ok' }),
      ]);
      mkdirSync(join(liveRoot, 'resource-ledger'), { recursive: true });
      writeFileSync(join(liveRoot, 'resource-ledger', 'events.jsonl'), `${ledgerLines.join('\n')}\n`);

      // Leave the first brain under cap so liveExecute is attempted and reports a brain-observed failure,
      // while marking the remaining brains full so the CLI exits promptly in the network-zero sandbox.
      const firstId = chain[0]?.id;
      const usageAccounts = cells.map(([, c]) => ({
        provider: c.provider,
        account: c.account,
        usedPercent: chain.find(x => x.id === firstId && x.provider === c.provider) ? 10 : 100,
        resetsAt: Date.now() + 3_600_000,
        status: 'ok',
      }));
      mkdirSync(join(liveRoot, 'status'), { recursive: true });
      writeFileSync(join(liveRoot, 'status', 'llm-usage.json'), JSON.stringify({ ts: Date.now(), accounts: usageAccounts }));

      const redactionsPath = join(ctx.universeRoot, 'redactions.tsv');
      writeFileSync(redactionsPath, 'Example Customer\tCustomer\n');

      const beforeLive = snapshotTree(liveRoot);

      const childEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: fakeHome,
        TMPDIR: fakeTmp,
        ELANOUS_EXPORT_REDACTIONS: redactionsPath,
        ELANOUS_RELEASE_LIVE_READ_ROOT: liveRoot,
      };
      const run = spawnElanousSync(
        ['--config-dir', rehearsalInstance, 'release', 'notes', '--stage-version', version, '--to', cutSha, '--out', notesFile],
        { bin: join(REPO, 'bin', 'elanous.mjs'), stateDir: rehearsalInstance, cwd: repo, env: childEnv, encoding: 'utf8', timeout: 60_000 },
      );

      if (run.status !== 0) {
        return simWorldFailure('notes-cli-failed', `rc=${run.status} stderr=${run.stderr} stdout=${run.stdout}`);
      }
      if (!existsSync(notesFile)) {
        return simWorldFailure('missing-notes-out', `expected notes output at ${notesFile}`);
      }

      let receipt: { from?: string; to?: string; graphRunId?: string } = {};
      try {
        receipt = JSON.parse(String(run.stdout ?? '').trim().split('\n').filter(Boolean).at(-1) ?? '{}') as typeof receipt;
      } catch {
        return simWorldFailure('invalid-receipt-json', `stdout=${run.stdout}`);
      }
      if (receipt.from !== baseSha) {
        return simWorldFailure('did-not-read-live-ledger', `receipt.from=${receipt.from} expected=${baseSha}`);
      }

      const afterLive = snapshotTree(liveRoot);
      const liveDiffs: string[] = [];
      for (const [k, v] of beforeLive) {
        if (afterLive.get(k) !== v) liveDiffs.push(`modified:${k}`);
      }
      for (const k of afterLive.keys()) {
        if (!beforeLive.has(k)) liveDiffs.push(`added:${k}`);
      }
      if (liveDiffs.length > 0) {
        return simWorldFailure('live-root-mutated', `liveRoot mutated: ${liveDiffs.join(', ')}`);
      }

      const rehearsalFiles = collectFiles(rehearsalInstance);
      const hasGraphRun = rehearsalFiles.some(f => f.includes('graph-runs/'));
      const ledgerPath = join(rehearsalInstance, 'resource-ledger', 'events.jsonl');
      const hasBrainObs = existsSync(ledgerPath) && readFileSync(ledgerPath, 'utf8').includes('"brain-observed"');
      if (!hasGraphRun) {
        return simWorldFailure('missing-rehearsal-graph-run', `no graph-runs written under ${rehearsalInstance}: ${rehearsalFiles.join(', ')}`);
      }
      if (!hasBrainObs) {
        return simWorldFailure('missing-rehearsal-brain-observed', `no brain-observed written under ${ledgerPath}`);
      }

      ctx.recorder.event('sup:goal-one-50271-proof', {
        seed: ctx.seed,
        version,
        liveFilesCount: afterLive.size,
        rehearsalFilesCount: rehearsalFiles.length,
        graphRunId: receipt.graphRunId ?? null,
      });
      return { ok: true };
    },
  },
];
