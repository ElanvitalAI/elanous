import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

async function exercise(root: string, reason: string) {
  const repo = join(root, 'repo.git'), seatState = join(root, 'seat');
  mkdirSync(repo, { recursive: true }); mkdirSync(seatState, { recursive: true });
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-19T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-19T00:00:00Z' } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main');
  writeFileSync(join(repo, 'README.md'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(repo, 'src/auth'), { recursive: true });
  writeFileSync(join(repo, 'src/auth/access.ts'), 'security'); git('add', '.'); git('commit', '-qm', 'security');
  const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', head);
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(join(root, 'land-rail/installable-main.json'), JSON.stringify({ head, passed: [head] }));
  const db = canaryLedger(root);
  try {
    db.query("INSERT INTO installs VALUES (?, '2026-12-19T00:00:00Z', ?, 'rail-1', 1)").run(base, reason === 'ok' ? 'fleet-canary-open' : 'fleet-canary-pending');
    db.query('INSERT INTO results VALUES (?, ?, ?)').run(base, 'implement-1', JSON.stringify({ reason }));
  } finally { db.close(); }
  let now = new Date('2026-12-19T01:00:00Z');
  const ledger = new DecisionLedger({ stateDir: root, now: () => now, repoRoot: repo, releaseRoot: root });
  const trigger = readTriggerDecl('graphs/triggers/rail-on-condition.yaml', resolve(import.meta.dir, '../../../..'));
  const input = { graphId: trigger.graphId, window: 'sim', stage: 'live' as const, attempt: 1, shadowDir: root, vars: { stateRoot: root, seatState } };
  const tick = () => runLanding(input, now, { commit: base, installedAt: '2026-12-19T00:00:00Z' });
  const first = tick();
  const card = ledger.list({ status: 'open' })[0];
  if (!card?.dueAt) return { first, status: 'missing', count: -1, decisions: -1 };
  now = new Date(Date.parse(card.dueAt) + 60_000); const after = tick();
  now = new Date(Date.parse(card.dueAt) + 120_000); tick();
  const store = openMsgStore(defaultMsgStorePath(root));
  let count: number;
  try { count = store.listByRecipient('OP').filter(m => m.body.includes(`${card.id} waits for you`) && m.body.includes('no green canary')).length; } finally { store.close(); }
  return { first, after, status: ledger.show(card.id).status, count, decisions: ledger.list({ status: 'decided' }).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51846', title: 'Security and non-green canary both notify the handoff seat',
  async run(ctx) {
    const red = await exercise(join(ctx.universeRoot, 'red'), 'verify/focused-red');
    const green = await exercise(join(ctx.universeRoot, 'green'), 'ok');
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    check('C1 non-green security OP notification', 1, red.count);
    check('E1 non-green security card and notification', ['open', 1, 0], [red.status, red.count, red.decisions]);
    check('E1 green security card and notification', ['open', 0, 0], [green.status, green.count, green.decisions]);
    check('U1 shipped runLanding non-green result', [true, true, 1], ['card' in red.first && !!red.first.card, !!red.after && 'card' in red.after && !!red.after.card, red.count]);
    check('U1 shipped runLanding green result', [true, true, 0], ['card' in green.first && !!green.first.card, !!green.after && 'card' in green.after && !!green.after.card, green.count]);
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
