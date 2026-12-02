// HAND-MIX-FROM-ATTRIBUTION — the command that feeds real fingerprints into the table: conventional reverts count, a seat named
// only by its PR branch resolves through the seat registry, and --write changes only mix.weights (route order · re-validated).
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runHandMix } from './attribution-mix-cli.js';
import { enrichFromSeatRegistry, parseCommitFingerprint, seatFromBranch, type AttributionRecord, type SeatFingerprintRow } from './attribution-mix.js';
import { dispatchPolicyPath } from './index.js';

const ROWS: SeatFingerprintRow[] = [
  { address: 'HAND-08', host: 'local', runtime: 'eln' },
  { address: 'HAND-AGY-2', host: 'sim-remote', runtime: 'codex' },
  { address: 'HAND-CC-3', host: 'local', runtime: 'claude-code', aliases: ['CC3'] },
];
const bySeat = new Map(ROWS.flatMap(r => [[r.address, r] as const, ...(r.aliases ?? []).map(a => [a, r] as const)]));

describe('conventional revert subjects count as reverts', () => {
  test('revert: … (#A) (#B) and revert(scope): … #A … (#B) name the reverted PR, not their own', () => {
    expect(parseCommitFingerprint('revert: PLUGIN-FIRST-RATCHET (#40637) — landed out of order (#40642)'))
      .toMatchObject({ pr: 40642, isRevert: true, revertedPr: 40637 });
    expect(parseCommitFingerprint('revert(els): roll back tab drag-reorder #40224 — clicks died (#40235)'))
      .toMatchObject({ pr: 40235, isRevert: true, revertedPr: 40224 });
    expect(parseCommitFingerprint('fix(els): handle revert key in the pane (#40300)')).toMatchObject({ isRevert: false, revertedPr: null });
  });
});

describe('seat from the PR branch → registry runtime / host', () => {
  test('only a prefix that is a registry address or alias resolves (hand08 → HAND-08 · cc3 alias) — fix/… stays unknown', () => {
    expect(seatFromBranch('hand08/ELS-FOO', bySeat)).toBe('HAND-08');
    expect(seatFromBranch('hand-agy-2/x', bySeat)).toBe('HAND-AGY-2');
    expect(seatFromBranch('cc3/schedule-wakeup-cap', bySeat)).toBe('HAND-CC-3');
    expect(seatFromBranch('fix/whatever', bySeat)).toBeNull();
    expect(seatFromBranch('hand99/x', bySeat)).toBeNull();
  });

  test('trailers win · a seat-less record takes its seat from prHeads · unknown seats stay unattributed', () => {
    const recs: AttributionRecord[] = [
      { pr: 1, paths: [], landed: true, reverted: false, reviewFindings: 0, seat: 'HAND-08', runtime: 'codex', host: 'sim-remote' },
      { pr: 2, paths: [], landed: true, reverted: false, reviewFindings: 0 },
      { pr: 3, paths: [], landed: true, reverted: false, reviewFindings: 0 },
      { pr: 4, paths: [], landed: true, reverted: false, reviewFindings: 0, seat: 'HAND-08' },
    ];
    const out = enrichFromSeatRegistry(recs, ROWS, { prHeads: { 2: 'hand-agy-2/a', 3: 'feat/b' } });
    expect(out[0]).toBe(recs[0]!);
    expect(out[1]).toMatchObject({ seat: 'HAND-AGY-2', runtime: 'codex', host: 'sim-remote' });
    expect(out[2]).toBe(recs[2]!);
    expect(out[3]).toMatchObject({ seat: 'HAND-08', runtime: 'eln', host: 'local' });
  });
});

describe('runHandMix — real git log + registry + PR heads → table and mix.weights', () => {
  test('a temp repo with seat-less squash commits: registry-filled kinds are measured; --write rewrites only mix.weights in route order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hand-mix-cli-'));
    try {
      const repo = join(dir, 'repo');
      mkdirSync(repo);
      const g = (args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], {
          encoding: 'utf8',
          env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' },
        });
        expect(r.status).toBe(0);
      };
      const commit = (rel: string, n: number, msg: string) => {
        mkdirSync(dirname(join(repo, rel)), { recursive: true });
        writeFileSync(join(repo, rel), `export const v = ${n};\n`);
        g(['add', '.']);
        g(['commit', '-q', '-m', msg]);
      };
      g(['init', '-q', '-b', 'main']);
      // Easy cells (docs) by a local eln hand named only by the branch; one by a Claude hand (co-author line).
      const heads: Array<{ number: number; headRefName: string }> = [];
      for (let i = 1; i <= 4; i++) { commit(`docs/a${i}.md`, i, `docs: note ${i} (#${100 + i})`); heads.push({ number: 100 + i, headRefName: `hand08/doc-${i}` }); }
      commit('docs/c.md', 9, 'docs: claude note (#120)\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
      // Remote eln hand (dispatch.yaml remote-hand = runtime eln · host remote): 4 easy docs, two reverted by the conventional form.
      for (let i = 1; i <= 4; i++) { commit(`docs/r${i}.md`, i, `docs: remote ${i} (#${200 + i})`); heads.push({ number: 200 + i, headRefName: `hand-agy-2/r-${i}` }); }
      commit('docs/r1.md', 99, 'revert: remote 1 (#201) — wrong (#290)');
      commit('docs/r2.md', 99, 'revert(docs): remote 2 #202 broke the index (#291)');

      const registry = join(dir, 'seat-registry.json');
      writeFileSync(registry, JSON.stringify({ version: 1, seats: [
        { address: 'HAND-08', host: 'local', target: 'els:w1/t1/p1', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'eln' },
        { address: 'HAND-AGY-2', host: 'sim-remote', target: 'w1:p1', wake: 'herdr', replyBody: 'agent', optIn: true, runtime: 'eln' },
      ] }));
      const prHeads = join(dir, 'pr-heads.json');
      writeFileSync(prHeads, JSON.stringify(heads));
      const policy = join(dir, 'dispatch.yaml');
      copyFileSync(dispatchPolicyPath(), policy);
      const before = readFileSync(policy, 'utf8');

      const dry = runHandMix({ repo, registryPath: registry, prHeadsPath: prHeads, policyPath: policy });
      expect(dry).toMatchObject({ records: 9, enrichedFromRegistry: 8, registry: 'ready', written: false });
      expect(dry.table.byTier.easy['hand-tab']).toMatchObject({ total: 4, reverted: 0 });
      expect(dry.table.byTier.easy['remote-hand']).toMatchObject({ total: 4, reverted: 2 });
      expect(readFileSync(policy, 'utf8')).toBe(before);
      const easy = dry.computed.weights.easy;
      // The whole easy route (dispatch.yaml route order); kinds with no landed rows keep their policy share.
      expect(Object.keys(easy)).toEqual(['hand-tab', 'remote-hand', 'agy-hand', 'codex-hand']);
      expect(Object.values(easy).reduce((a, b) => a + b, 0)).toBe(100);
      expect(easy['hand-tab']!).toBeGreaterThan(easy['remote-hand']!);

      const wrote = runHandMix({ repo, registryPath: registry, prHeadsPath: prHeads, policyPath: policy, write: true });
      expect(wrote.written).toBe(true);
      const after = readFileSync(policy, 'utf8');
      expect(parse(after).mix.weights.easy).toEqual(easy);
      const changedLines = after.split('\n').filter((l, i) => l !== before.split('\n')[i]);
      expect(changedLines).toEqual([`    easy: { ${Object.entries(easy).map(([k, v]) => `${k}: ${v}`).join(', ')} }`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the command refuses a bad --limit and a missing --repo with exit 2', () => {
    const script = new URL('./attribution-mix-cli.ts', import.meta.url).pathname;
    for (const args of [[], ['--repo', '.', '--limit', '0'], ['--repo', '.', '--registry', '/nonexistent/seat-registry.json']]) {
      const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
      expect(r.status).toBe(2);
    }
  });
});
