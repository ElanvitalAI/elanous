import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function check(root: string, part: string): string[] {
  const errors: string[] = [], repo = join(root, 'repo.git'), seat = join(root, 'seat');
  mkdirSync(repo, { recursive: true }); mkdirSync(seat, { recursive: true });
  const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
  const git = (...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_AUTHOR_DATE: at(0).toISOString(), GIT_COMMITTER_DATE: at(0).toISOString() } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main'); git('remote', 'add', 'origin', repo);
  const land = (path: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), path);
    git('add', '.'); git('commit', '-qm', path); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git('rev-parse', 'HEAD'); recordGreen(root, sha, at(0), undefined); return sha;
  };
  const base = land('README.md'), oldFile = 'src/secret/old.ts', newFile = 'src/secret/new.ts';
  const old = land(oldFile), io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const graphId = readTriggerDecl('graphs/triggers/rail-on-condition.yaml', join(import.meta.dir, '../../../..')).graphId;
  const tick = (m: number) => runLanding({ graphId, stage: 'live', window: String(m), attempt: 1, shadowDir: root,
    vars: { stateRoot: root, seatState: seat } }, at(m), { commit: base }, io);
  const ledger = new DecisionLedger({ stateDir: root, now: () => at(62), repoRoot: repo, releaseRoot: root });
  const first = tick(61), firstId = 'card' in first ? first.card : undefined;
  if (!firstId) return [`${part}: expected first council card, observed ${JSON.stringify(first)}`];
  const original = ledger.show(firstId);
  if (!original.pendingQuestion?.includes(oldFile)) errors.push(`${part}: expected ordinary card to list ${oldFile}, observed ${original.pendingQuestion}`);
  ledger.decide(firstId, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'lgtm');
  land(newFile);
  const second = tick(62), secondId = 'card' in second ? second.card : undefined;
  if (!secondId || secondId === firstId) return [...errors, `${part}: expected retry card after incomplete approval, observed ${JSON.stringify(second)}`];
  const retry = ledger.show(secondId);
  const list = retry.pendingQuestion ?? '';
  if (!list.includes(oldFile) || list.includes(newFile)) errors.push(`${part}: expected old range file ${oldFile} without ${newFile}, observed ${list}`);
  if (!retry.scqa.s.includes(`${base}..${old}`)) errors.push(`${part}: expected old pair ${base}..${old}, observed ${retry.scqa.s}`);
  const store = openMsgStore(defaultMsgStorePath(root));
  try {
    const mail = store.listByRecipient(landingPolicy().handoff).find(m => m.body.includes(secondId) && m.body.startsWith('🚨 Council '));
    if (!mail || !mail.body.includes(oldFile) || mail.body.includes(newFile)) errors.push(`${part}: expected retry mail listing ${oldFile} without ${newFile}, observed ${mail?.body ?? 'no mail'}`);
  } finally { store.close(); }
  ledger.decide(secondId, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, `read ${oldFile}`);
  const approved = tick(63);
  if (!('decision' in approved) || approved.decision !== 'council-approve') errors.push(`${part}: expected old-file approval council-approve, observed ${JSON.stringify(approved)}`);
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50476', title: 'A pending council question keeps its own risk files',
  async run(ctx) {
    const errors: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      try { errors.push(...check(join(ctx.universeRoot, part), part)); }
      catch (e) { errors.push(`${part}: expected completed landing tick, observed ${String(e)}`); }
    }
    return errors.length ? simWorldFailure(errors.join('\u2028')) : { ok: true };
  },
}];
