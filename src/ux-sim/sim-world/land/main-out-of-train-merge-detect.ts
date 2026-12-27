import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseOutOfTrainPolicy } from '../../../kit/out-of-train-merge/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { OUT_OF_TRAIN_POLICY_PATH } from '../../../loop-agent/v3/out-of-train-merge-door.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

// MAIN-OUT-OF-TRAIN-MERGE-DETECT — the REAL carrier path: the policy's carrier card ticks its obligation body (supervisorTick), whose
// land slot runs the detector with its live doors — git through ELANOUS_REPO (a real repo in this universe), the land-graph ledgers,
// the detector state and the GATE-DESK under this universe's state root. Only the mail door is a fake (the admin-obligations precedent).
// Main receives: one train landing · one direct push · one `gh pr merge` whose commit date is a month old (arrival, not commit time,
// starts its clock) · one PR whose ledger row trails by a few minutes · later one direct push while the ledger holds a broken row.

const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)

const git = (repo: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-OUT-OF-TRAIN-MERGE-DETECT',
  title: 'A merge that arrives on main outside the landing ledger is alerted once and re-gated, through the carrier\'s own tick',
  async run(ctx) {
    const { policy } = parseOutOfTrainPolicy(readFileSync(OUT_OF_TRAIN_POLICY_PATH, 'utf8'));
    if (!policy) return { ok: false, diff: 'policy refused' };
    const root = ctx.universeRoot; const repo = join(root, 'repo'); const stateRoot = join(root, 'state');
    const lg = join(stateRoot, 'land-graph'); mkdirSync(repo, { recursive: true }); mkdirSync(lg, { recursive: true });
    const T0 = Date.now();
    git(repo, ['init', '-q', '-b', 'main']);
    const land = (subject: string, dateMs: number) => {
      writeFileSync(join(repo, 'f.txt'), `${subject}\n`);
      git(repo, ['add', '.']);
      const date = `@${Math.floor(dateMs / 1000)} +0000`;
      git(repo, ['commit', '-q', '-m', subject], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
      git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']); // the ref the policy reads
      return git(repo, ['rev-parse', 'HEAD']);
    };
    const ledgerRow = (pr: number) => `${JSON.stringify({ at: new Date().toISOString(), mode: 'live', pr, head: 'a'.repeat(40), event: 'landed' })}\n`;
    writeFileSync(join(lg, 'ledger.jsonl'), ledgerRow(101));
    writeFileSync(join(lg, 'train.jsonl'), '');

    const card = loadCard(policy.carrier);
    mkdirSync(agentHome(stateRoot, card.id), { recursive: true });
    const mails: { key: string; to: string; body: string }[] = []; const keys = new Set<string>();
    const post = (key: string, to: string, body: string) => { if (keys.has(key)) return null; keys.add(key); mails.push({ key, to, body }); return mails.length; };
    const prevRepo = process.env.ELANOUS_REPO;
    process.env.ELANOUS_REPO = repo;
    try {
      const body = createObligationBody({ stateRoot, card }, { ...liveObligationDeps({ stateRoot, card }), post: (k, to, b) => post(k, to, b) });
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: (k, to, b) => post(k, to, b), beat: () => {} };
      const tick = async (min: number) => { await supervisorTick(card, body, ports, new Date(T0 + min * MIN)); };
      const alerts = () => mails.filter(m => m.key.startsWith('out-of-train:'));
      const jobs = () => liveDeskStore(stateRoot).list().filter(j => j.kind === 'pregate-light').map(j => `${j.params.pr}@${j.params.head}`);

      land('feat: through the train (#101)', T0 - 120 * MIN);
      await tick(0);                                         // first run: the lookback window · #101 in the ledger
      const direct = land('hotfix straight onto main', T0);
      const old = land('fix: merged by gh pr merge (#103)', T0 - 30 * 24 * 60 * MIN); // a month-old commit date, pushed now
      const trailing = land('feat: ledger row comes a few minutes later (#104)', T0);
      await tick(1);                                         // arrived · inside grace → pending, no alert
      if (alerts().length) return { ok: false, diff: `alerted inside grace: ${alerts().map(m => m.key).join(',')}` };
      appendFileSync(join(lg, 'ledger.jsonl'), ledgerRow(104));
      await tick(1 + policy.graceMin + 1);
      const got = alerts().map(m => m.key.replace('out-of-train:', '')).sort();
      if (JSON.stringify(got) !== JSON.stringify([direct, old].sort())) return { ok: false, diff: `alerts ${JSON.stringify(got)} want direct+old · trailing=${trailing.slice(0, 8)}` };
      if (alerts().some(m => m.to !== policy.alertTo)) return { ok: false, diff: `alert to ${alerts().map(m => m.to).join(',')}` };
      if (JSON.stringify(jobs().sort()) !== JSON.stringify([`0@${direct}`, `103@${old}`].sort())) return { ok: false, diff: `ratchet re-gate jobs ${JSON.stringify(jobs())}` };
      if (!alerts().find(m => m.key.endsWith(direct))!.body.includes('pregate-light ')) return { ok: false, diff: 'direct push alert hides the re-gate job' };

      await tick(1 + policy.graceMin + 2);                   // nothing new: no repeat mail, no second job
      if (alerts().length !== 2 || jobs().length !== 2) return { ok: false, diff: `repeat: alerts ${alerts().length} jobs ${jobs().length}` };

      appendFileSync(join(lg, 'ledger.jsonl'), '{broken\n'); // a broken ledger row holds the verdict
      const late = land('hotfix while the ledger is broken', T0 + 30 * MIN);
      await tick(30); await tick(30 + policy.graceMin + 1);
      if (alerts().length !== 2) return { ok: false, diff: 'alerted while the ledger had a broken row' };
      writeFileSync(join(lg, 'ledger.jsonl'), ledgerRow(101) + ledgerRow(104));
      await tick(30 + policy.graceMin + 2);                  // ledger repaired → the held arrival is judged (its clock started at arrival)
      if (!alerts().some(m => m.key.endsWith(late)) || alerts().length !== 3) return { ok: false, diff: `after repair: ${alerts().map(m => m.key.slice(-8)).join(',')}` };

      ctx.recorder.event('land.out-of-train-merge-detect', { alerted: 3, regated: jobs().length, trailingInTrain: true, brokenHeld: true });
      return { ok: true };
    } finally {
      if (prevRepo === undefined) delete process.env.ELANOUS_REPO; else process.env.ELANOUS_REPO = prevRepo;
    }
  },
}];
