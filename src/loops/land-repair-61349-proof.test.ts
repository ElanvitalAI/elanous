import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { world } from '../ux-sim/sim-world/supervisors/rail-cuts-at-green.js';
import { runGitCommand } from '../git-fs/runner.js';
import { recordGreen } from '../land-graph/train/main-red-state.js';
import { triggerEventLedgerPath } from './trigger-events.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-land-repair-61349-proof.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('security approval and urgent retry work together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61349-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('a reverted security change still raises a card and releases the green safe prefix', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-security-revert-'));
  try {
    const w = world(root, 'green'), repo = join(root, 'repo.git');
    const git = (...args: string[]) => {
      const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
      if (r.status !== 0 || r.errorCode) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git('rm', 'src/auth/access.ts');
    git('commit', '-qm', 'revert security change');
    const end = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', end);
    recordGreen(root, end, new Date('2026-12-19T00:00:00Z'), undefined);
    w.tick(61);
    const card = w.card().list({ status: 'open' });
    expect(card).toHaveLength(1);
    expect(card[0]!.pendingQuestion).toContain('src/auth/access.ts');
    expect(card[0]!.pendingQuestion).toContain('No net changed lines');
    expect(w.sent()).toBe(1);
    w.tick(77);
    expect(w.sent()).toBe(1);
    const event = readFileSync(triggerEventLedgerPath(root), 'utf8');
    expect(event).toContain(w.middle.slice(0, 12));
    expect(event).not.toContain(end.slice(0, 12));
    expect(w.card().list({ status: 'open' })).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('an unanswered urgent security question releases only the safe prefix at expiry', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-urgent-expiry-'));
  try {
    const w = world(root, 'green'), repo = join(root, 'repo.git');
    const git = (...args: string[]) => {
      const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-19T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-19T00:00:00Z' } });
      if (r.status !== 0 || r.errorCode) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    mkdirSync(join(repo, 'src/loops'), { recursive: true });
    writeFileSync(join(repo, 'src/loops/rail-sim.ts'), 'urgent fix');
    git('add', '.'); git('commit', '-qm', 'urgent rail fix'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const urgent = git('rev-parse', 'HEAD');
    recordGreen(root, urgent, new Date('2026-12-19T00:00:00Z'), undefined);
    mkdirSync(join(root, 'cos/council'), { recursive: true });
    writeFileSync(join(root, 'cos/council/minutes.jsonl'), JSON.stringify({ table: [{ id: 'rail', state: 'red', red: ['one', 'two', 'three'] }] }) + '\n');
    w.tick(61); w.tick(75);
    expect(w.sent()).toBe(0);
    w.tick(76);
    expect(w.sent()).toBe(1);
    const event = readFileSync(triggerEventLedgerPath(root), 'utf8');
    expect(event).toContain(w.middle.slice(0, 12));
    expect(event).not.toContain(w.end.slice(0, 12));
    expect(event).not.toContain(urgent.slice(0, 12));
    w.tick(77);
    expect(w.sent()).toBe(1);
    expect(w.card().list({ status: 'open' })).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
