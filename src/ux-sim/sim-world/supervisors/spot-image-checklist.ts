// SPOT-IMAGE-CHECKLIST — Bake checks the readiness checklist and login files before promotion, keeping the prior image on failure
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkImage, verifyWorker, workerProbe, workerSetup } from '../../../../scripts/dr/golden-worker.js';
import { DR_TOOLS, FAKE_GCLOUD, workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/policy.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import { serverBunPolicy } from '../../../kit/server-bun/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const DR = resolve(import.meta.dir, '../../../../scripts/dr');
const BAKE_SCRIPT = join(DR, 'hq-golden-bake.sh');
const EXPECTED_CHECK_IDS = ['node_modules', 'mirror_clean', 'source_managed', 'source_whole', 'history_whole', 'no_login'] as const;
const BAKE_WHEN_IDS = ['mirror_clean', 'source_managed', 'source_whole', 'history_whole'] as const;

function runBake(root: string, guardStatus: 'ok' | 'missing') {
  const dir = mkdtempSync(join(root, `bake-${guardStatus}-`));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'gcloud'), FAKE_GCLOUD);
  chmodSync(join(dir, 'bin', 'gcloud'), 0o755);
  workerFixture(dir);

  const hostBin = join(dir, 'host-bin');
  mkdirSync(hostBin);
  symlinkSync(process.execPath, join(hostBin, 'bun'));

  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'x');
  git('add', '.');
  git('-c', 'user.email=sim@elanous.invalid', '-c', 'user.name=sim', 'commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const sha = git('rev-parse', 'HEAD').stdout.trim();

  mkdirSync(join(dir, 'dr', 'tools'), { recursive: true });
  for (const t of DR_TOOLS) writeFileSync(join(dir, 'dr', 'tools', t), `#!/bin/bash\necho ${t}\n`);
  writeFileSync(
    join(dir, 'dr', 'tools', 'hq-cloud-startup.sh'),
    '#!/bin/bash\necho \'[hq-cloud-startup] {"outcome":"noop-no-decision"}\'\n',
    { mode: 0o755 },
  );

  const log = join(dir, 'calls.log');
  const r = spawnSync('bash', [BAKE_SCRIPT, '--apply', '--boot-test'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${hostBin}:/usr/bin:/bin`,
      FAKE_LOG: log,
      FAKE_SHA: sha,
      FAKE_GUARD: guardStatus,
      ELANOUS_SEAT_STATE: dir,
      DR_DIR: join(dir, 'dr'),
      ELANOUS_STATE_DIR: dir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      DR_HQ_REPO: repo,
    },
  });

  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  const checksPath = join(dir, 'dr', 'image-checks.jsonl');
  const checkRows = existsSync(checksPath)
    ? readFileSync(checksPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  const lastOut = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  const promoted = /images create elanous-hq-golden-\d{8}-\d{4} --source-image=.*--family=elanous-hq-golden/.test(calls);
  const candidateCreated = /images create elanous-hq-golden-\d{8}-\d{4}-candidate /.test(calls);
  const candidateDeleted = /images delete elanous-hq-golden-\d{8}-\d{4}-candidate /.test(calls);
  return { status: r.status, lastOut, promoted, candidateCreated, candidateDeleted, checkRows, stderr: r.stderr };
}

function runWorkerChecklist(root: string) {
  const home = mkdtempSync(join(root, 'worker-checklist-'));
  const bin = join(home, '.bun', 'bin');
  const mirror = join(home, ...DEFAULT_HQ_REPO_SEGMENTS);
  const staged = join(home, 'staged');
  const seat = join(staged, ...DEFAULT_SEAT_STATE_SEGMENTS);
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: '1', NODE_ENV: 'test' as const };
  const shell = (script: string) => spawnSync('bash', ['-s'], { input: script, env, cwd: home, encoding: 'utf8' });

  try {
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(seat, 'bin'), { recursive: true });
    workerFixture(seat);
    for (const [name, body] of Object.entries({
      bun: `if [ "$1" = --version ]; then echo ${serverBunPolicy().version}; else mkdir -p node_modules/.bin; touch node_modules/.bin/tsc; chmod +x node_modules/.bin/tsc; fi`,
      typst: 'true',
      pwsh: 'true',
      node: 'echo v26.0',
      gh: 'true',
      codex: `echo codex-cli ${loadHandSpawnPolicy().codex.pinVersion}`,
      tailscale: 'true',
      eln: 'echo 0.4.23',
      df: 'printf "header\\nroot 1 1 80000000 1%% /\\n"',
    })) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }

    const setup = shell(`set -e
      git init -q -b main seed
      echo lock > seed/bun.lock
      git -C seed add bun.lock
      git -C seed -c user.name=sim -c user.email=sim@example.invalid commit -qm base
      git clone -q --bare seed "${mirror}"
      pwa="$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out"
      mkdir -p "$pwa"; echo page > "$pwa/index.html"
      ${workerSetup(staged)}`);
    if (setup.status !== 0) {
      return { ok: false, reason: 'worker setup failed', detail: setup.stderr };
    }

    const goodProbe = shell(workerProbe());
    if (goodProbe.status !== 0) {
      return { ok: false, reason: 'worker probe failed', detail: goodProbe.stderr };
    }
    const normalizeMem = (out: string) => out.replace(/^mem_total_kb=.*$/m, 'mem_total_kb=32000000');
    const nowTip = Date.now() / 1000;
    const goodChecks = verifyWorker(normalizeMem(goodProbe.stdout), nowTip, '0.4.23');
    const checkIds = goodChecks.checks.map(c => c.id);
    const missingIds = EXPECTED_CHECK_IDS.filter(id => !checkIds.includes(id));
    if (goodChecks.failed.length > 0 || missingIds.length > 0) {
      return { ok: false, reason: 'expected all checklist items to pass', detail: JSON.stringify({ failed: goodChecks.failed, missingIds }) };
    }

    const policy = loadReadinessPolicy();
    const missingBakeWhen = BAKE_WHEN_IDS.filter(id => !policy.when?.[id]?.includes('bake'));
    if (missingBakeWhen.length > 0) {
      return { ok: false, reason: 'expected bake-when items in readiness policy', detail: JSON.stringify(missingBakeWhen) };
    }

    const dirtyMirrorOut = normalizeMem(goodProbe.stdout).replace(/^mirror_clean=.*$/m, 'mirror_clean=dirty');
    const dirtyCheck = checkImage(dirtyMirrorOut, nowTip, '0.4.23');
    if (dirtyCheck.failed.length === 0) {
      return { ok: false, reason: 'dirty mirror_clean must fail bake checklist', detail: JSON.stringify(dirtyCheck) };
    }

    const secretToken = 'synthetic-secret-token-value';
    writeFileSync(join(home, '.netrc'), secretToken);
    const loginProbe = shell(workerProbe());
    if (loginProbe.stdout.includes(secretToken)) {
      return { ok: false, reason: 'probe leaked login file contents', detail: 'secret token present in stdout' };
    }
    const loginCheck = checkImage(normalizeMem(loginProbe.stdout), nowTip, '0.4.23');
    const hasNetrcName = loginCheck.failed.some(f => f.includes('LOGIN ~/.netrc'));
    let threwOnVerify = false;
    try {
      verifyWorker(normalizeMem(loginProbe.stdout), nowTip, '0.4.23');
    } catch {
      threwOnVerify = true;
    }
    if (!hasNetrcName || !threwOnVerify) {
      return { ok: false, reason: 'login file was not rejected by filename', detail: JSON.stringify({ failed: loginCheck.failed, threwOnVerify }) };
    }

    return { ok: true, checkIds, loginFailed: loginCheck.failed, dirtyFailed: dirtyCheck.failed };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const passBake = runBake(ctx.universeRoot, 'ok');
  ctx.recorder.event('bake-pass', { status: passBake.status, promoted: passBake.promoted, checkRows: passBake.checkRows.length });
  if (passBake.status !== 0 || !passBake.promoted || passBake.checkRows.length !== 1 || passBake.checkRows[0].failed.length !== 0) {
    return simWorldFailure('passing bake did not promote image or record clean checklist', JSON.stringify(passBake));
  }

  const failBake = runBake(ctx.universeRoot, 'missing');
  ctx.recorder.event('bake-reject', { status: failBake.status, promoted: failBake.promoted, candidateCreated: failBake.candidateCreated, candidateDeleted: failBake.candidateDeleted });
  if (failBake.status === 0 || failBake.promoted || !failBake.candidateCreated || !failBake.candidateDeleted || failBake.checkRows.length !== 1 || failBake.checkRows[0].failed.length === 0) {
    return simWorldFailure('failed bake promoted image or did not keep prior family image', JSON.stringify(failBake));
  }

  const checklist = runWorkerChecklist(ctx.universeRoot);
  ctx.recorder.event('worker-checklist', checklist);
  if (!checklist.ok) {
    return simWorldFailure(checklist.reason ?? 'worker checklist failed', checklist.detail ?? '');
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-IMAGE-CHECKLIST',
    title: 'Bake checks the readiness checklist and login files before promotion, keeping the prior image on failure',
    run,
  },
];
