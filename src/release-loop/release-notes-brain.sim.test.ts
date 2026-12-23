import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { stageReleaseNotes } from '../cli/release-cli.js';
import { brainFor } from '../kit/brain-door/door.js';
import { cellKey, foldBrainFacts } from '../kit/brain-door/ledger.js';
import { catalogCandidate } from '../kit/brain-door/live.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../kit/brain-door/policy.js';
import { rehearsalSteps, releaseSteps } from './release-graph-exec.js';
import { RELEASE_NOTES_ROLE, type NotesBrainDeps } from './release-notes-brain.js';

// The real door rules and the shipped policy. Only sign-in, usage and the model reply are simulated.
const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!;
const chain = policy.roles[RELEASE_NOTES_ROLE]!.order!.map(id => catalogCandidate(policy, id)!);

const fallback = (parse(readFileSync('graphs/policies/release-proof.yaml', 'utf8')) as { notes: { fallback: string } }).notes.fallback;

function door(full: (provider: string) => boolean): NonNullable<NotesBrainDeps['door']> {
  const at = new Date().toISOString();
  const cells = [...new Map(chain.flatMap(c => (c.accounts.length ? c.accounts : [c.pool ?? '*']).map(account => [cellKey('sim', c.provider, account), { provider: c.provider, account }] as const)))];
  const fact = { event: 'brain-observed' as const, at, by: 'sim', host: 'sim' };
  const book = foldBrainFacts(cells.flatMap(([, c]) => [{ ...fact, ...c, fact: 'signin' as const, signedIn: true }, { ...fact, ...c, fact: 'ok' as const }]));
  const usage = cells.map(([, c]) => ({ ...c, usedPercent: full(c.provider) ? 100 : 10, resetsAt: Date.now() + 3_600_000, status: 'ok' }));
  return {
    policy: () => ({ policy, errors: [] }), candidatesFor: () => chain, report: () => ({ class: 'ok', resetAt: null }),
    ask: input => brainFor({ ...input, candidates: input.candidates!, host: 'sim', nowMs: Date.now() },
      { book, usage, caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null }, policy),
  };
}

async function stage(brain: NotesBrainDeps, commits: Array<[file: string, title: string]>) {
  const root = mkdtempSync(join(tmpdir(), 'notes-brain-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 's@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 's@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    mkdirSync(join(root, 'release', '0.4.23'), { recursive: true });
    writeFileSync(join(root, 'release', '0.4.23', 'release.json'), JSON.stringify({ version: '0.4.23', publishedAt: '2026-12-22T00:00:00Z', sourceCommit: git('rev-parse', 'HEAD') }));
    for (const [file, title] of commits) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), title);
      git('add', file); git('commit', '-q', '-m', title);
    }
    writeFileSync(join(root, 'redactions.tsv'), 'Example Customer\tCustomer\n');
    const out = join(root, 'out', 'notes.md');
    const receipt = await stageReleaseNotes({ version: '0.4.24', to: 'HEAD', out }, { cwd: root, root, ledgerRoot: root, redactionsPath: join(root, 'redactions.tsv'), brain });
    return { receipt, notes: readFileSync(out, 'utf8') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const APP: Array<[string, string]> = [['apps/desktop/a.ts', '[OP] Reconnect the desktop after sleep (DESKTOP-RECONNECT-1) (#7)'], ['src/x.ts', '[OP] Internal gate change (GATE-X-1) (#8)']];

test('a brain that fails hands the summary to the next brain the door allows', async () => {
  const asked: string[] = [];
  const { receipt, notes } = await stage({ door: door(() => false), execute: async id => {
    asked.push(id);
    if (asked.length === 1) throw new Error('usage limit reached');
    return '- The desktop reconnects after sleep.';
  } }, APP);
  expect(new Set(asked).size).toBe(2);
  expect(notes).toContain('- The desktop reconnects after sleep.');
  expect(receipt.notesWarning).toBeUndefined();
});

test('a full subscription is skipped without a call', async () => {
  const asked: string[] = [];
  await stage({ door: door(p => p === chain[0]!.provider), execute: async id => { asked.push(id); return '- Works.'; } }, APP);
  expect(asked).toHaveLength(1);
  expect(chain.find(c => c.id === asked[0])!.provider).not.toBe(chain[0]!.provider);
});

test('with every brain out, the release goes on with a neutral sentence and the card names every full window', async () => {
  const { receipt, notes } = await stage({ door: door(() => true), execute: async () => { throw new Error('must not run'); } }, APP);
  expect(notes).toContain(`## What you get\n\n- ${fallback}\n`);
  for (const title of ['Reconnect the desktop', 'Internal gate change']) expect(notes).not.toContain(title);
  expect(receipt.notesWarning).toContain('A person must edit the release notes before publish');
  expect(receipt.notesWarning).not.toContain('must not run');
  for (const c of chain) expect(receipt.notesWarning).toContain(c.id);
  expect(receipt.notesWarning).toContain('100% used');
});

test('the agent processes are stopped after a summary and after a stop', async () => {
  const stopped: string[] = [];
  await stage({ door: door(() => false), execute: async () => '- Works.', dispose: async () => { stopped.push('answered'); } }, APP);
  await stage({ door: door(() => true), execute: async () => '', dispose: async () => { stopped.push('all out'); throw new Error('already gone'); } }, APP);
  expect(stopped).toEqual(['answered', 'all out']);
});

test('no route of this role may spend the codex default account or credits', () => {
  expect(new Set(chain.map(c => c.provider)).size).not.toBe(1);
  for (const c of chain) { expect(c.accounts).not.toContain('default'); expect(c.billing).toBe('subscription'); }
});

test('the rehearsal runs the release\'s own notes command with isolated writes and live reads', () => {
  const clock = { rehearsalAt: '2026-12-22T13:00:00Z', cutAt: '2026-12-22T19:00:00Z', publishAt: '2026-12-22T21:00:00Z' };
  const opts = { repo: '/r', instanceRoot: '/live' } as never;
  const files = { notesFile: '/h/rehearsal/notes.md', prepDir: '/h/rehearsal/prep' };
  const cmd = rehearsalSteps('0.4.24', clock, files, opts).find(s => s.id === 'notes')!.cmd!;
  expect(cmd).toContain('export ELANOUS_RELEASE_LIVE_READ_ROOT=/live && ');
  expect(cmd).toContain('--config-dir /h/rehearsal/instance ');
  expect(cmd).not.toContain('--config-dir /live ');
  expect(cmd).toContain('--out /h/rehearsal/notes.md');
  const real = releaseSteps('0.4.24', clock, files, opts).find(s => s.id === 'notes')!.cmd!;
  expect(cmd.replace('export ELANOUS_RELEASE_LIVE_READ_ROOT=/live && ', '').replace('--config-dir /h/rehearsal/instance', '--config-dir /live').replace('release-0.4.24-rehearsal', 'release-0.4.24')).toBe(real);
});
