import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { decidedMain, decisions } from '../../../loops/rail-landing.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import type { SimWorldScenario } from '../types.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 26, 0, minute));
const read = 'src/exec-requests/store.ts', unread = 'src/exec-requests/later.ts', plain = 'src/kit/brain-supply/live.ts';

/** A real repository with the installed build and what landed after it. Every commit was measured GREEN; `answered` has an approved card. */
function world(root: string, name: string, landed: readonly string[], answered: number) {
  const dir = join(root, name), repo = join(dir, 'repo.git');
  mkdirSync(repo, { recursive: true });
  const git = (minute: number, ...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_COMMITTER_DATE: at(minute).toISOString(), GIT_AUTHOR_DATE: at(minute).toISOString() } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const land = (minute: number, path: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), String(minute));
    git(minute, 'add', path); git(minute, 'commit', '-qm', path);
    return git(minute, 'rev-parse', 'HEAD');
  };
  git(0, 'init', '-qb', 'main');
  const installed = land(0, 'README.md'), shas = landed.map((path, i) => land(i + 1, path)), head = shas.at(-1)!;
  mkdirSync(join(dir, 'land-rail')); mkdirSync(join(dir, 'loops'));
  writeFileSync(join(dir, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: at(5).toISOString(), failingChecks: [] }));
  writeFileSync(join(dir, 'land-rail/installable-main.json'), JSON.stringify({ head, at: at(5).toISOString(), since: {}, passed: [installed, ...shas] }));
  const approve = (sha: string, card: string) => writeFileSync(decisions(dir), JSON.stringify({ at: at(6).toISOString(),
    pair: `${installed}..${sha}`, batch: `${installed}..${sha}`, decision: 'council-approve', card }) + '\n', { flag: 'a' });
  approve(shas[answered]!, 'D-read');
  const next = () => { try { return decidedMain(dir, repo, installed, head, undefined, true, +at(8)); } catch (error) { return (error as Error).name; } };
  return { shas, next, approve, ask: (sha: string) => appendTriggerEvent(triggerEventLedgerPath(dir), 'rail.now', { actor: 'OP', why: 'install now', expected_sha: sha }, at(7)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPROVAL-ENDS-AT-ITS-COMMIT', title: 'An ask for a later commit does not install a security file that no answered question held',
  async run(ctx) {
    const later = world(ctx.universeRoot, 'later', [read, unread], 0);
    assert.equal(later.next(), later.shas[0], 'without the ask the answered commit is installed');
    later.ask(later.shas[1]!);
    assert.equal(later.next(), 'LandingDecisionRefusal', 'the asked commit holds a file nobody read');
    later.approve(later.shas[1]!, 'D-both');
    assert.equal(later.next(), later.shas[1], 'its own answer installs it');
    // Nothing new to read after the answered commit: the ask goes on without another question.
    const safe = world(ctx.universeRoot, 'safe', [read, plain], 0);
    safe.ask(safe.shas[1]!);
    assert.equal(safe.next(), safe.shas[1]);
    // The asked commit lies inside the answered range.
    const inside = world(ctx.universeRoot, 'inside', [read, unread], 1);
    inside.ask(inside.shas[0]!);
    assert.equal(inside.next(), inside.shas[0]);
    ctx.recorder.event('approval.ends-at-its-commit', { refused: 1, installed: 4 });
    return { ok: true };
  },
}];
