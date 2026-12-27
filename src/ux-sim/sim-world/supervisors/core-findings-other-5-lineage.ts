import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail, liveOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { decideMainLineageLanding, repairMainLineage } from '../../../land-graph/main-lineage-repair.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const body = '[TRAIN-MANAGER → L0 TC] HAND-08 mail#483461: GitHub origin/main(636ff8ec · root 250d33e7) and existing lineage(2c5f98ad) have unrelated histories; pregate merge-main git exit=128(MAIN_MERGE_CONFLICT), lands 0 in 60 min, Main verification main_status_stale. Canonical main lineage and landing-blocking decision required.';

/** The remote is an isolated local Git device; Git and the landing repair are real. */
export async function checkMainLineage(ctx: SimWorldScenarioContext) {
  const source = join(ctx.universeRoot, 'lineage-source');
  const checkout = join(ctx.universeRoot, 'lineage-checkout');
  mkdirSync(source, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', 'user.name', 'Synthetic');
  git(source, 'config', 'user.email', 'synthetic@example.invalid');
  writeFileSync(join(source, 'fixture'), 'shared\n');
  git(source, 'add', 'fixture');
  git(source, 'commit', '-qm', 'shared');
  const shared = git(source, 'rev-parse', 'HEAD');
  writeFileSync(join(source, 'fixture'), 'main\n');
  git(source, 'commit', '-qam', 'main');
  git(source, 'checkout', '-qb', 'topic', shared);
  writeFileSync(join(source, 'fixture'), 'topic\n');
  git(source, 'commit', '-qam', 'topic');
  git(ctx.universeRoot, 'clone', '-q', '--depth=1', '--branch', 'topic', `file://${source}`, checkout);
  git(checkout, 'fetch', '-q', '--depth=1', 'origin', 'main:refs/remotes/origin/main');
  const related = () => spawnSync('git', ['merge-base', 'origin/main', 'HEAD'], { cwd: checkout, encoding: 'utf8' });
  if (related().status === 0) return simWorldFailure('fixture unexpectedly has a visible merge base');
  const door = { repair: (facts: Parameters<typeof repairMainLineage>[1]) => repairMainLineage(checkout, facts) };
  const disabled = decideMainLineageLanding(body, false, door);
  if (disabled.status !== 'RED' || !disabled.blocked || disabled.repaired || related().status === 0)
    return simWorldFailure(JSON.stringify(disabled), 'disabled repair did not leave the landing blocked');

  const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
  if (!spec) return simWorldFailure('TC organ missing');
  const box: OrganMail[] = [{ id: 484827, from: 'TRAIN-MANAGER', kind: 'request', body }];
  let filed = 0;
  let enableRepair = false;
  const liveDecision = liveOrganMail(join(ctx.universeRoot, 'mail.db'), checkout).mainLineageDecision!;
  const decisions: string[] = [];
  const port: OrganMailPort = {
    unread: address => address === 'TC' ? box.slice() : [], reply: () => {},
    ack: (_address, id) => { const i = box.findIndex(m => m.id === id); if (i >= 0) box.splice(i, 1); },
    mainLineageDecision: (mail, enabled) => {
      const decision = liveDecision(mail, enabled && enableRepair);
      decisions.push(`${decision.status}:${decision.repaired}`);
      return decision;
    },
    fileGoal: cell => { filed++; return cell; },
  };
  const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
  if (first.read !== 1 || filed !== 0 || box.length !== 1 || decisions[0] !== 'RED:false' || related().status === 0)
    return simWorldFailure(JSON.stringify({ first, filed, decisions, unread: box.length }), 'blocked decision was treated as a completed repair');
  enableRepair = true;
  const result = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
  const after = related();
  if (result.read !== 1 || Number(filed) !== 1 || JSON.stringify(decisions) !== '["RED:false","GREEN:true"]' || after.status !== 0 || after.stdout.trim() !== shared)
    return simWorldFailure(JSON.stringify({ result, filed, decisions, after: after.stdout, status: after.status }), 'mail did not restore the measured lineage');
  ctx.recorder.event('main-lineage-real-repair', { disabled: disabled.status, decisions, mergeBaseRestored: true });
  return { ok: true } as const;
}
