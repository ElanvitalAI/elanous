// DR-GOLDEN-DAILY-REVIVE — the scene. The real daily bake (scripts/dr/hq-golden-bake.sh --apply --boot-test --refresh-warm) with the
// real warm-standby provisioner (scripts/dr/hq-cloud-up.sh) over the shared fake gcloud (no cloud call) and a fake tailnet join hook.
// C1: a bake whose refreshed standby rejoins the tailnet → today's image · one ledger row · the warm standby re-provisioned from the
//     NEW image (warm=ok) · the join hook ran for hq-cloud with its project/zone/user/HQ dir · nothing deleted.
// C2: the standby cannot rejoin (hook fails · hook missing) → never «ready»: the new standby VM is deleted, the standby is rolled back
//     to yesterday's image — which must rejoin too, so with the tailnet still refusing it is deleted as well (rollback-failed) — and
//     the bake fails (the trigger owner gets the card). No standby is ever left «ready» off the tailnet.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DR_TOOLS, FAKE_GCLOUD } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const DR = resolve(import.meta.dir, '../../../../scripts/dr');
const PREV = 'elanous-hq-golden-prev';

function bake(root: string, join_: 'ok' | 'fail' | 'missing') {
  const dir = mkdtempSync(join(root, 'golden-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'gcloud'), FAKE_GCLOUD); chmodSync(join(dir, 'bin', 'gcloud'), 0o755);
  const log = join(dir, 'calls.log');
  const repo = join(dir, 'repo'); mkdirSync(repo);
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q'); writeFileSync(join(repo, 'a.txt'), 'x'); git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  mkdirSync(join(dir, 'dr', 'tools'), { recursive: true });
  for (const t of DR_TOOLS) writeFileSync(join(dir, 'dr', 'tools', t), `#!/bin/bash\necho ${t}\n`);
  const hook = join(dir, 'join.sh');
  if (join_ !== 'missing') {
    writeFileSync(hook, join_ === 'ok'
      ? '#!/bin/bash\necho "join $1 $DR_JOIN_PROJECT $DR_JOIN_ZONE $DR_JOIN_USER $DR_JOIN_HQD" >> "$FAKE_LOG"\n'
      : '#!/bin/bash\necho "join-refused $1" >> "$FAKE_LOG"\nexit 1\n');
    chmodSync(hook, 0o755);
  }
  const r = spawnSync('bash', [join(DR, 'hq-golden-bake.sh'), '--apply', '--boot-test', '--refresh-warm', '--sha', sha], {
    encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_LOG: log, FAKE_SHA: sha, FAKE_PREV_IMG: PREV,
      DR_DIR: join(dir, 'dr'), ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit', DR_HQ_REPO: repo, DR_GCP_SA: '',
      DR_GOLDEN_KEEP: '3', DR_TAILNET_JOIN: hook, GOLDEN_USER: 'u1', DR_HQ_DIR_NAME: 'elanous-hq' },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  const last = JSON.parse((r.stdout ?? '').trim().split('\n').pop() || '{}') as Record<string, unknown>;
  const ledger = join(dir, 'dr', 'golden-ledger.tsv');
  const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').slice(1) : [];
  const image = String(last.image ?? '');
  const standbys = [...calls.matchAll(/instances create hq-cloud .*?--image (\S+)/g)].map((m) => m[1] === image ? 'new' : m[1] === PREV ? 'prev' : m[1]);
  return {
    rc: r.status, outcome: last.outcome ?? null, warm: last.warm ?? (String(last.error ?? '').replace(/^warm standby refresh /, '') || null),
    imageToday: /^elanous-hq-golden-\d{8}-\d{4}$/.test(image), ledgerRows: rows.length,
    standbys, joinCalls: [...calls.matchAll(/^join(-refused)? hq-cloud.*$/gm)].map((m) => m[0]),
    standbyDeleted: /instances delete hq-cloud .*--delete-disks=all/.test(calls),
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const seen = { joins: bake(root, 'ok'), refused: bake(root, 'fail'), missing: bake(root, 'missing') };
  ctx.recorder.event('golden-daily-revive', seen);
  const expected = {
    joins: { rc: 0, outcome: 'ok', warm: 'ok', imageToday: true, ledgerRows: 1, standbys: ['new'],
      joinCalls: ['join hq-cloud pearlplaygroud asia-northeast3-a u1 elanous-hq'], standbyDeleted: false },
    refused: { rc: 1, outcome: 'fail', warm: `fail(rollback-failed:${PREV})`, imageToday: true, ledgerRows: 1, standbys: ['new', 'prev'],
      joinCalls: ['join-refused hq-cloud', 'join-refused hq-cloud'], standbyDeleted: true },
    missing: { rc: 1, outcome: 'fail', warm: `fail(rollback-failed:${PREV})`, imageToday: true, ledgerRows: 1, standbys: ['new', 'prev'],
      joinCalls: [], standbyDeleted: true },
  };
  return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'golden daily revive evidence', diff: JSON.stringify({ seen, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF', title: 'DR-GOLDEN-DAILY-REVIVE: the daily bake refreshes the warm standby only when it rejoins the tailnet — otherwise rollback and a failed bake', run },
];
