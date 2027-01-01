// DR-GOLDEN-IMAGE — hq-golden-bake.sh against a fake gcloud (no cloud call). Expected values are literals written here,
// not read from the script or the policy, so a changed default shows up as a failing case.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, 'hq-golden-bake.sh');
const UP_SCRIPT = join(import.meta.dir, 'hq-cloud-up.sh');
const DOWN_SCRIPT = join(import.meta.dir, 'hq-cloud-down.sh');
const STARTUP_SCRIPT = join(import.meta.dir, 'hq-cloud-startup.sh');
const SCAN_SCRIPT = join(import.meta.dir, 'golden-secret-scan.sh');
import { DR_TOOLS, FAKE_GCLOUD, workerFixture } from './hq-golden-bake.test-fixture.js';

// The real builder and boot canary spawn multiple Bun processes on shared workers.
setDefaultTimeout(60_000);

let dir: string;
let repo: string;
let sha: string;
let log: string;
let ledger: string;

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args, '--sha', sha], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      ELANOUS_SEAT_STATE: dir, FAKE_LOG: log,
      FAKE_SHA: sha,
      DR_DIR: join(dir, 'dr'),
      ELANOUS_STATE_DIR: dir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      DR_HQ_REPO: repo,
      DR_GCP_SA: '',
      DR_GOLDEN_KEEP: '3',
      ...env,
    },
    timeout: 60_000,
  });
  const lines = (r.stdout ?? '').trim().split('\n');
  return { rc: r.status, out: r.stdout ?? '', last: JSON.parse(lines[lines.length - 1] ?? '{}'), calls: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

function runScript(script: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_LOG: log, FAKE_SHA: sha, DR_DIR: join(dir, 'dr'), DR_GCP_SA: '', DR_TAILNET_JOIN: join(dir, 'ok-join.sh'), ...env },
    timeout: 60_000,
  });
  const lines = (r.stdout ?? '').trim().split('\n');
  return { rc: r.status, out: r.stdout ?? '', last: JSON.parse(lines[lines.length - 1] || '{}'), calls: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'golden-bake-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'gcloud'), FAKE_GCLOUD);
  chmodSync(join(dir, 'bin', 'gcloud'), 0o755);
  workerFixture(dir);
  log = join(dir, 'calls.log');
  ledger = join(dir, 'dr', 'golden-ledger.tsv');
  repo = join(dir, 'repo');
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  mkdirSync(repo);
  git('init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'x');
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  sha = git('rev-parse', 'HEAD').stdout.trim();
  mkdirSync(join(dir, 'dr', 'tools'), { recursive: true });
  for (const t of DR_TOOLS) writeFileSync(join(dir, 'dr', 'tools', t), `#!/bin/bash\necho ${t}\n`);
  // the tailnet join hook (DR-GOLDEN-DAILY-REVIVE): a passing fake that records the context hq-cloud-up hands it
  writeFileSync(join(dir, 'ok-join.sh'), `#!/bin/bash\necho "join $1 $DR_JOIN_PROJECT $DR_JOIN_ZONE $DR_JOIN_USER $DR_JOIN_HQD" >> "$FAKE_LOG"\n`);
  chmodSync(join(dir, 'ok-join.sh'), 0o755);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('hq-golden-bake.sh', () => {
  test('dry-run on an empty guest reports the unit plan without a verified inventory', () => {
    const r = run([], { FAKE_UNITS: 'units 0/4' });
    expect(r.rc, r.out).toBe(0);
    expect(r.last).toMatchObject({ outcome: 'ok', apply: 0 });
    expect(r.out).toContain('DRY: install standby units');
    expect(r.last.units).toBeNull();
    expect(r.last.unitsPlanned).toBe(4);
    expect(existsSync(ledger)).toBe(false);
    expect(r.calls).not.toContain('compute ssh');
    expect(r.calls).not.toContain('instances create');
    expect(r.calls).not.toContain('images create');
    expect(r.calls).not.toContain('instances delete');
  });

  test('expired credential is a census-blind failure with a ledger row, not a silent skip', () => {
    const r = run(['--apply'], { FAKE_AUTH_FAIL: '1' });
    expect(r.rc).toBe(3);
    expect(r.last.outcome).toBe('fail');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL credential');
  });

  test('a secret left on the builder means no image, and the builder is still deleted', () => {
    const r = run(['--apply'], { FAKE_SECRET: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('fail');
    expect(r.calls).not.toContain('images create');
    expect(r.calls).toMatch(/instances delete elanous-hq-golden-builder-\d{8}-\d{4} .*--delete-disks=all/);
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL 비밀 잔여');
  });

  test('a clean bake images the stopped builder, deletes it, and prunes only unreferenced images beyond 3', () => {
    mkdirSync(join(dir, 'dr', 'work'), { recursive: true });
    writeFileSync(join(dir, 'dr', 'work', 'src.tar.zst'), 'yesterday'); // a leftover from the previous day must not block today's bake
    const r = run(['--apply'], {
      FAKE_IMAGES: 'elanous-hq-golden-new elanous-hq-golden-d1 elanous-hq-golden-d2 elanous-hq-golden-d3 elanous-hq-golden-d4',
      FAKE_USED: 'elanous-hq-golden-d3',
    });
    expect(r.rc).toBe(0);
    expect(r.last.outcome).toBe('ok');
    expect(r.calls).toMatch(/instances stop elanous-hq-golden-builder-/);
    expect(r.calls).toMatch(/images create elanous-hq-golden-\d{8}-\d{4}-candidate --source-disk=elanous-hq-golden-builder-/);
    expect(r.calls).toMatch(/instances delete elanous-hq-golden-builder-/);
    expect(r.calls).toContain('images delete elanous-hq-golden-d4');
    expect(r.calls).not.toContain('images delete elanous-hq-golden-d3');
    const rows = readFileSync(ledger, 'utf8').trim().split('\n');
    expect(rows[0]).toBe('ts_kst\timage\tfamily\tsha\teln_version\tsize_gb\tbake_sec\tsecrets_scan\tboot_test\tnote');
    expect(rows[1]).toContain('\tok\t');
    expect(rows[1]).toContain('units 4/4');
    expect(r.last).toMatchObject({ unitsPlanned: 4, units: 'units 4/4' });
    expect(r.calls.indexOf('hq standby-units --install')).toBeLessThan(r.calls.indexOf('images create'));
  });

  test('an incomplete standby unit receipt blocks image creation', () => {
    const r = run(['--apply'], { FAKE_UNITS: 'units 3/4' });
    expect(r.rc).toBe(1);
    expect(r.calls).toContain('hq standby-units --install');
    expect(r.calls).not.toContain('images create');
  });

  test('a guest build without the els hand prep bakes no image', () => {
    const r = run(['--apply'], { FAKE_ELS_PREP_MISSING: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('fail');
    expect(r.calls).not.toContain('images create');
    expect(readFileSync(ledger, 'utf8')).toContain('els hand prep missing');
  });

  test('a failed guest build step bakes no image even when eln already reports the sha', () => {
    const r = run(['--apply'], { FAKE_BUILD_FAIL: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('fail');
    expect(r.calls).not.toContain('images create');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL guest build');
  });

  test('the new image stays outside the family until the boot test passes', () => {
    const r = run(['--apply', '--boot-test']);
    expect(r.rc).toBe(0);
    expect(r.last).toMatchObject({ outcome: 'ok', promoted: true });
    const dep = r.calls.indexOf('-candidate --source-disk');
    const boot = r.calls.indexOf('instances create elanous-hq-golden-boottest-');
    const act = r.calls.indexOf('--source-image=');
    expect(dep).toBeGreaterThan(-1); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (indexOf found)
    expect(boot).toBeGreaterThan(dep);
    expect(act).toBeGreaterThan(boot);
  });

  test('a missing official guard blocks family publication even without --boot-test', () => {
    const r = run(['--apply'], { FAKE_GUARD: 'missing:guard' });
    expect(r.calls).toContain('worker-readiness');
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('--family=');
  });

  test('a failed boot test removes the unverified candidate and never promotes it', () => {
    const r = run(['--apply', '--boot-test', '--refresh-warm'], { FAKE_BOOT_BAD: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('fail');
    expect(r.calls).toMatch(/images delete elanous-hq-golden-\d{8}-\d{4}-candidate/);
    expect(r.calls).not.toContain('--source-image=');
    expect(r.calls).not.toContain('instances create hq-cloud');
  });

  test('a failed disk census deletes no image', () => {
    const r = run(['--apply'], {
      FAKE_IMAGES: 'elanous-hq-golden-new elanous-hq-golden-d1 elanous-hq-golden-d2 elanous-hq-golden-d3 elanous-hq-golden-d4',
      FAKE_DISKS_FAIL: '1',
    });
    expect(r.last.prune).toBe('census-fail');
    expect(r.calls).not.toMatch(/images delete elanous-hq-golden-d/);
  });

  test('a rejected ledger append never reports a completed bake', () => {
    const r = run(['--apply'], { GOLDEN_LEDGER: join(dir, 'dr') });
    expect(r.rc).toBe(1);
    expect(r.last).toEqual({ outcome: 'fail', error: 'golden ledger write failed' });
    expect(r.calls).not.toContain('images create');
  });

  test('a repo bundle that cannot be made or sent bakes no image', () => {
    spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: repo });
    const noBundle = run(['--apply']);
    expect(noBundle.rc).toBe(1);
    expect(noBundle.calls).not.toContain('images create');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL git bundle');
  });

  test('G4: a clean bake ships the DR tools and the secret scanner to the builder', () => {
    const r = run(['--apply']);
    expect(r.rc).toBe(0);
    expect(r.calls).toMatch(/compute scp \S*src\.tar\.zst \S*dr-tools\.tar .*golden-secret-scan\.sh \S*hq-cloud-startup\.sh /);
  });

  test('G4: a missing required DR tool bakes no image even with a reduced tool override', () => {
    rmSync(join(dir, 'dr', 'tools', 'dr-promote.sh'));
    const r = run(['--apply', '--boot-test'], { DR_GOLDEN_TOOLS: 'cred-smoke.sh' });
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('instances create');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL DR 도구 없음: dr-promote.sh');
  });

  test('G4: a secret inside a DR tool bakes no image and never prints the secret', () => {
    const secret = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    writeFileSync(join(dir, 'dr', 'tools', 'edge-retarget.sh'), `#!/bin/bash\nKEY=${secret}\n`);
    const r = run(['--apply']);
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('instances create');
    expect(r.out).toContain('aws-key');
    expect(r.out).not.toContain(secret);
    expect(readFileSync(ledger, 'utf8')).toContain('DR 도구 비밀 검사 실패');
  });

  test('G4: a DR tool that cannot be copied bakes no image', () => {
    chmodSync(join(dir, 'dr', 'tools', 'cred-smoke.sh'), 0o000);
    const r = run(['--apply']);
    chmodSync(join(dir, 'dr', 'tools', 'cred-smoke.sh'), 0o644);
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('instances create');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL DR 도구 복사 실패: cred-smoke.sh');
  });

  test('G4: the builder gets the full tool list, and the boot test checks every tool', () => {
    const r = run(['--apply', '--boot-test']);
    expect(r.rc).toBe(0);
    expect(r.calls).toContain("GOLDEN_DR_TOOLS='dr-promote.sh dr-restore.sh cred-restore.sh cred-smoke.sh hq-cloud-services.sh edge-retarget.sh roster-reconcile.sh cred-enum.py'");
    expect(r.calls).toMatch(/for f in dr-promote\.sh .* cred-enum\.py; do test -s/);
  });

  test('G4: a boot test executes the baked startup script and rejects an image that omits it', () => {
    const r = run(['--apply', '--boot-test'], { FAKE_G4_STARTUP_MISSING: '1' });
    expect(r.rc).toBe(1);
    expect(r.calls).toContain('/usr/local/bin/hq-cloud-startup.sh');
    expect(r.calls).not.toMatch(/compute scp .*hq-cloud-startup\.sh .*boottest/);
    expect(r.calls).not.toContain('--source-image=');
  });

  test('G4: a boot test whose image lacks the DR tools fails and never promotes', () => {
    const r = run(['--apply', '--boot-test'], { FAKE_G4_TOOLS_MISSING: '1' });
    expect(r.rc).toBe(1);
    expect(r.calls).toContain('hq-cloud-startup.sh');
    expect(r.calls).not.toContain('--source-image=');
    expect(r.calls).toMatch(/images delete elanous-hq-golden-\d{8}-\d{4}-candidate/);
  });

  test('a repo bundle that fails to copy bakes no image', () => {
    const r = run(['--apply'], { FAKE_SCP_BUNDLE_FAIL: '1' });
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('images create');
    expect(readFileSync(ledger, 'utf8')).toContain('FAIL scp repo bundle');
  });
});

describe('G4 bake + existing standby', () => {
  test('a secret scan that cannot read the tools bakes no image', () => {
    const fakeScan = join(dir, 'scan-fail.sh');
    writeFileSync(fakeScan, '#!/bin/bash\necho "SECRET-SCAN-ERROR read x"\nexit 3\n');
    const r = run(['--apply'], { DR_GOLDEN_SECRET_SCAN: fakeScan });
    expect(r.rc).toBe(1);
    expect(r.calls).not.toContain('instances create');
    expect(readFileSync(ledger, 'utf8')).toContain('DR 도구 비밀 검사 실패(rc=3)');
  });
  const seedStandby = () => writeFileSync(log, 'compute instances create hq-cloud --zone z\n');
  test('a stopped pre-G4 standby gets the hq-dr-restore SA and the startup-script/role metadata before it starts', () => {
    seedStandby();
    const r = runScript(UP_SCRIPT, [], { FAKE_VM_SA: 'elanous-ops-automation@example-project.iam.gserviceaccount.com', DR_HQ_DIR_NAME: 'elanous-hq' });
    expect(r.rc).toBe(0);
    expect(r.last.ready).toBe(true);
    const sa = r.calls.indexOf('instances set-service-account hq-cloud');
    const md = r.calls.indexOf('instances add-metadata hq-cloud');
    const start = r.calls.indexOf('instances start hq-cloud');
    expect(sa).toBeGreaterThan(-1); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (indexOf found)
    expect(md).toBeGreaterThan(sa);
    expect(start).toBeGreaterThan(md);
    expect(r.calls).toContain('--service-account hq-dr-restore@example-project.iam.gserviceaccount.com');
    expect(r.calls).toMatch(/add-metadata hq-cloud .*elanous-role=hq-cloud-hq.*--metadata-from-file startup-script=\S*hq-cloud-startup\.sh/);
  });
  test('a standby whose metadata update fails is not ready and is not started', () => {
    seedStandby();
    const r = runScript(UP_SCRIPT, [], { FAKE_ADDMETA_FAIL: '1', DR_HQ_DIR_NAME: 'elanous-hq' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
    expect(r.calls).not.toContain('instances start hq-cloud');
  });
  test('a standby whose SA cannot be changed is not ready and is not started', () => {
    seedStandby();
    const r = runScript(UP_SCRIPT, [], { FAKE_VM_SA: 'other@p.iam.gserviceaccount.com', FAKE_SETSA_FAIL: '1', DR_HQ_DIR_NAME: 'elanous-hq' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
    expect(r.calls).not.toContain('instances start hq-cloud');
  });
});

describe('hq-cloud-up.sh readiness', () => {
  test('all conditions met → ready:true', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x']);
    expect(r.rc).toBe(0);
    expect(r.last.ready).toBe(true);
  });
  test('G4: a new VM gets the hq-dr-restore SA, the startup-script and the mirrored role attribute', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { DR_HQ_DIR_NAME: 'elanous-hq' });
    expect(r.rc).toBe(0);
    expect(r.calls).toContain('--service-account hq-dr-restore@example-project.iam.gserviceaccount.com');
    expect(r.calls).toContain('elanous-role=hq-cloud-hq');
    expect(r.calls).toContain('elanous-hq-dir=elanous-hq');
    expect(r.calls).toMatch(/--metadata-from-file startup-script=\S*hq-cloud-startup\.sh/);
  });
  test('G4: a missing startup-script refuses to create the HQ VM', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { DR_HQ_STARTUP_SCRIPT: join(dir, 'none.sh'), DR_HQ_DIR_NAME: 'elanous-hq' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
    expect(r.calls).not.toContain('instances create');
  });
  test('a failed uid fix is not ready', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { FAKE_UID_FAIL: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
  });
  test('missing eln is not ready', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { FAKE_ELN_MISSING: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
  });
  test('a failed tailnet join is not ready', () => {
    const join_ = join(dir, 'join-fail.sh');
    writeFileSync(join_, '#!/bin/bash\nexit 1\n');
    chmodSync(join_, 0o755);
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { DR_TAILNET_JOIN: join_ });
    expect(r.rc).toBe(1);
    expect(r.last).toMatchObject({ ready: false, tailnet: 'join-failed' });
  });
  test('DR-GOLDEN-DAILY-REVIVE: the join hook gets the VM, project, zone, HQ user and HQ dir', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { DR_HQ_DIR_NAME: 'elanous-hq', GOLDEN_USER: 'u1' });
    expect(r.rc).toBe(0);
    expect(r.last).toMatchObject({ ready: true, tailnet: 'hq-cloud' });
    expect(r.calls).toContain('join hq-cloud example-project asia-northeast3-a u1 elanous-hq');
  });
  test('DR-GOLDEN-DAILY-REVIVE: a missing join hook is not ready (never «pending» and ready)', () => {
    const r = runScript(UP_SCRIPT, ['--image', 'elanous-hq-golden-x'], { DR_TAILNET_JOIN: join(dir, 'no-join') });
    expect(r.rc).toBe(1);
    expect(r.last).toMatchObject({ ready: false, tailnet: 'join-missing' });
  });
  test('DR-GOLDEN-DAILY-REVIVE: a warm provision whose join fails is deleted, never stopped as a standby', () => {
    const fail = join(dir, 'join-fail.sh');
    writeFileSync(fail, '#!/bin/bash\nexit 1\n');
    chmodSync(fail, 0o755);
    for (const hook of [fail, join(dir, 'no-join')]) {
      const r = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-x'], { DR_TAILNET_JOIN: hook });
      expect(r.rc).toBe(1);
      expect(r.last.ready).toBe(false);
      expect(r.last.note).toContain('provision: tailnet');
      expect(r.calls).toMatch(/instances delete hq-cloud .*--delete-disks=all/);
      expect(r.calls).not.toContain('instances stop hq-cloud');
    }
  });
  test('the warm standby VM runs as the restore identity, not the creator SA (DR-1213 G1)', () => {
    const r = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-x']);
    expect(r.rc).toBe(0);
    expect(r.calls).toMatch(/instances create hq-cloud .*--service-account hq-dr-restore@example-project\.iam\.gserviceaccount\.com/);
    writeFileSync(log, ''); // Each independent creation starts with an empty fake cloud.
    const otherProject = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-x'], { DR_GCP_PROJECT: 'other-project' });
    expect(otherProject.rc).toBe(0);
    expect(otherProject.calls).toContain('--service-account hq-dr-restore@other-project.iam.gserviceaccount.com');
    writeFileSync(log, '');
    const over = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-x'], { DR_VM_SA: 'other@p.iam.gserviceaccount.com' });
    expect(over.calls).toMatch(/--service-account other@p\.iam\.gserviceaccount\.com/);
  });
  test('a provision that fails after create deletes its new VM so a rollback provision is not refused', () => {
    const r = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-x'], { FAKE_ELN_MISSING: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.ready).toBe(false);
    expect(r.calls).toMatch(/instances delete hq-cloud .*--delete-disks=all/);
    const back = runScript(UP_SCRIPT, ['--provision', '--image', 'elanous-hq-golden-prev']);
    expect(back.rc).toBe(0);
    expect(back.last.ready).toBe(true);
  });
});

describe('hq-cloud-down.sh deletion report', () => {
  test('a VM confirmed absent after delete → deleted:true', () => {
    const r = runScript(DOWN_SCRIPT, ['--vm', 'elanous-hq-dr-x']);
    expect(r.rc).toBe(0);
    expect(r.last.deleted).toBe(true);
  });
  test('a failed delete whose existence check also fails is never deleted:true', () => {
    const r = runScript(DOWN_SCRIPT, ['--vm', 'elanous-hq-dr-x'], { FAKE_DELETE_FAIL: '1', FAKE_DESCRIBE_ERR: '1' });
    expect(r.rc).toBe(1);
    expect(r.last.deleted).toBeNull();
  });
});

describe('hq-cloud-startup.sh (G4 · scene ② unattended)', () => {
  const me = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
  const dec = (o: Record<string, unknown>) => JSON.stringify({ decision_id: 'DEC-20261213-160500', scenario: 'B_CLOUD', target: 'hq-cloud', approval: { state: 'auto' }, ...o });
  function boot(env: Record<string, string>) {
    const tools = join(dir, 'tools');
    mkdirSync(tools, { recursive: true });
    writeFileSync(join(tools, 'dr-promote.sh'), '#!/bin/bash\n');
    chmodSync(join(tools, 'dr-promote.sh'), 0o755);
    const decFile = join(dir, 'dec.json');
    const r = spawnSync('bash', [STARTUP_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env, DR_STARTUP_ROLE: 'hq-cloud-hq', DR_STARTUP_HOST: 'hq-cloud', DR_STARTUP_TOOLS: tools,
        DR_STARTUP_STATE: join(dir, 'st'), DR_STARTUP_DECDIR: join(dir, 'decisions'), DR_STARTUP_USER: me,
        DR_STARTUP_PULL: `cat ${decFile}`, DR_STARTUP_RUN: `echo "$DR_ID $DR_DEC_FILE" >> ${join(dir, 'launched.log')}`,
        ...env,
      },
      timeout: 30_000,
    });
    const lines = (r.stdout ?? '').trim().split('\n');
    const last = JSON.parse((lines[lines.length - 1] ?? '').replace(/^\[hq-cloud-startup\] /, '') || '{}');
    const launched = existsSync(join(dir, 'launched.log')) ? readFileSync(join(dir, 'launched.log'), 'utf8') : '';
    return { rc: r.status, last, launched, decFile };
  }
  const put = (body: string) => writeFileSync(join(dir, 'dec.json'), body);

  test('the startup probe reads an approved decision without launching promotion', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_PROBE: '1' });
    expect(r.last.outcome).toBe('pull-ok');
    expect(r.launched).toBe('');
  });

  test('no decision on dream is a no-op (boot test · planned move)', () => {
    put('');
    const r = boot({});
    expect(r.rc).toBe(0);
    expect(r.last.outcome).toBe('noop-no-decision');
    expect(r.launched).toBe('');
  });
  test('a VM whose role attribute is not hq-cloud-hq does nothing', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_ROLE: 'hq-cloud-worker' });
    expect(r.last.outcome).toBe('noop-role');
    expect(r.launched).toBe('');
  });
  test('B_CLOUD ∧ approval auto ∧ target = this host launches dr-promote once, and a reboot does not launch it again', () => {
    put(dec({}));
    const first = boot({});
    expect(first.rc).toBe(0);
    expect(first.last).toMatchObject({ outcome: 'promoted', decision: 'DEC-20261213-160500' });
    expect(first.launched).toContain('DEC-20261213-160500');
    expect(readFileSync(join(dir, 'decisions', 'DEC-20261213-160500.json'), 'utf8')).toContain('B_CLOUD');
    const again = boot({});
    expect(again.last.outcome).toBe('noop-already-run');
    expect(again.launched.trim().split('\n').length).toBe(1);
  });
  test('approval pending · another scenario · another target are no-ops', () => {
    put(dec({ approval: { state: 'pending' } }));
    expect(boot({}).last.outcome).toBe('noop-approval');
    put(dec({ scenario: 'A_MSB1' }));
    expect(boot({}).last.outcome).toBe('noop-scenario');
    put(dec({ target: 'msb1' }));
    const r = boot({});
    expect(r.last.outcome).toBe('noop-target');
    expect(r.launched).toBe('');
  });
  test('a failed pull is reported as a failure, not a no-op', () => {
    const r = boot({ DR_STARTUP_PULL: 'exit 7' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('pull-failed');
  });
  test('an unreadable decision file is a failure', () => {
    put('{not json');
    const r = boot({});
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('decision-unreadable');
  });
  test('a failed launch is a failure and leaves no done marker, so the next boot retries', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_RUN: 'exit 3' });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('promote-failed');
    expect(existsSync(join(dir, 'st', 'done-DEC-20261213-160500'))).toBe(false);
  });
  function fakeSystemdRun(rc: number) {
    const f = join(dir, 'fake-systemd-run');
    writeFileSync(f, `#!/bin/bash\nprintf '%s\\n' "$*" >> ${join(dir, 'unit.log')}\nexit ${rc}\n`);
    chmodSync(f, 0o755);
    return f;
  }
  test('the real launch path runs dr-promote with the pulled decision file and --apply in a waited user unit', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_RUN: '', DR_STARTUP_USER: me, DR_STARTUP_SYSTEMD_RUN: fakeSystemdRun(0) });
    expect(r.rc).toBe(0);
    expect(r.last.outcome).toBe('promoted');
    const unit = readFileSync(join(dir, 'unit.log'), 'utf8');
    expect(unit).toContain('--user --wait --collect --unit dr-promote-DEC-20261213-160500');
    expect(unit).toContain('--setenv=DR_APPLY_CONFIRM=TRANSFER');
    expect(unit).toContain(`dr-promote.sh --decision ${join(dir, 'decisions', 'DEC-20261213-160500.json')} --apply`);
    expect(existsSync(join(dir, 'st', 'done-DEC-20261213-160500'))).toBe(true);
  });
  test('a dr-promote unit that fails is recorded as a failure and the next boot retries it', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_RUN: '', DR_STARTUP_USER: me, DR_STARTUP_SYSTEMD_RUN: fakeSystemdRun(1) });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('promote-failed');
    expect(readFileSync(join(dir, 'st', 'startup-last.json'), 'utf8')).toContain('promote-failed');
    expect(existsSync(join(dir, 'st', 'done-DEC-20261213-160500'))).toBe(false);
  });
  test('the default pull: an unreadable decisions dir on dream is pull-failed, an empty one is no decision, the newest file wins', () => {
    const dream = join(dir, 'dream');
    const ssh = join(dir, 'fake-ssh');
    writeFileSync(ssh, `#!/bin/bash\nHOME=${dream} bash -c "\${@: -1}"\n`); // the last argument is the remote command
    chmodSync(ssh, 0o755);
    const env = { DR_STARTUP_PULL: '', DR_STARTUP_USER: me, DR_STARTUP_SSH: ssh };
    const missing = boot(env);
    expect(missing.rc).toBe(1);
    expect(missing.last.outcome).toBe('pull-failed');
    const decs = join(dream, '.elanous-hq', 'dr', 'decisions');
    mkdirSync(decs, { recursive: true });
    expect(boot(env).last.outcome).toBe('noop-no-decision');
    const emptyFile = join(decs, 'DEC-20261213-145000.json');
    writeFileSync(emptyFile, '');
    const empty = boot(env);
    expect(empty.rc).toBe(1);
    expect(empty.last.outcome).toBe('decision-unreadable');
    expect(empty.launched).toBe('');
    rmSync(emptyFile);
    writeFileSync(join(decs, 'DEC-20261213-150000.json'), dec({ decision_id: 'DEC-20261213-150000', approval: { state: 'pending' } }));
    spawnSync('touch', ['-t', '202001010000', join(decs, 'DEC-20261213-150000.json')]);
    writeFileSync(join(decs, 'DEC-20261213-160500.json'), dec({}));
    const newest = boot(env);
    expect(newest.last).toMatchObject({ outcome: 'promoted', decision: 'DEC-20261213-160500' });
  });
  test('the default pull: a failed listing on dream is pull-failed with a status record, never «no decision»', () => {
    const dream = join(dir, 'dream');
    mkdirSync(join(dream, '.elanous-hq', 'dr', 'decisions'), { recursive: true });
    const badBin = join(dir, 'bad-bin');
    mkdirSync(badBin);
    writeFileSync(join(badBin, 'ls'), '#!/bin/bash\necho "ls: I/O error" >&2\nexit 2\n'); // an injected external failure, not a permission bit
    chmodSync(join(badBin, 'ls'), 0o755);
    const ssh = join(dir, 'fake-ssh');
    writeFileSync(ssh, `#!/bin/bash\nHOME=${dream} PATH=${badBin}:$PATH bash -c "\${@: -1}"\n`);
    chmodSync(ssh, 0o755);
    const r = boot({ DR_STARTUP_PULL: '', DR_STARTUP_USER: me, DR_STARTUP_SSH: ssh });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('pull-failed');
    expect(readFileSync(join(dir, 'st', 'startup-last.json'), 'utf8')).toContain('pull-failed');
    expect(r.launched).toBe('');
  });
  test('a decision file that cannot be written stops before any launch', () => {
    put(dec({}));
    const ro = join(dir, 'ro');
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    const r = boot({ DR_STARTUP_DECDIR: join(ro, 'decisions') });
    chmodSync(ro, 0o755);
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('decision-write-failed');
    expect(r.launched).toBe('');
  });
  test('missing DR tools in the image is a failure', () => {
    put(dec({}));
    const r = boot({ DR_STARTUP_TOOLS: join(dir, 'no-tools') });
    expect(r.rc).toBe(1);
    expect(r.last.outcome).toBe('tools-missing');
  });
});

describe('worker script preparation', () => {
  test('scans the staged tools before emitting setup; missing or secret tools fail closed', () => {
    const script = join(import.meta.dir, 'golden-worker.sh');
    const call = () => spawnSync('bash', ['-c', 'source "$1"; worker_script "$2"', 'bash', script, import.meta.dir], {
      encoding: 'utf8', env: { ...process.env, ELANOUS_SEAT_STATE: dir },
    });
    const clean = call();
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain('set -eo pipefail');
    const tool = join(dir, 'OP/tools/hq-find-guard/bin/bun');
    writeFileSync(tool, 'AGE-SECRET-KEY-1QWERTYUIOPASDFGHJKLZXCVBNM');
    const secret = call();
    expect(secret.status).not.toBe(0);
    expect(secret.stdout).toBe('');
    rmSync(tool);
    const missing = call();
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe('');
  });
});

describe('golden-secret-scan.sh', () => {
  test('a read error from grep is a scan error (exit 3), never clean', () => {
    const d = join(dir, 'scan-err');
    mkdirSync(d);
    writeFileSync(join(d, 'a.sh'), 'echo ok\n');
    const badBin = join(dir, 'grep-bin');
    mkdirSync(badBin);
    writeFileSync(join(badBin, 'grep'), '#!/bin/bash\necho "grep: read error" >&2\nexit 2\n');
    chmodSync(join(badBin, 'grep'), 0o755);
    const r = spawnSync('bash', [SCAN_SCRIPT, d], { encoding: 'utf8', env: { ...process.env, PATH: `${badBin}:${process.env.PATH}` } });
    expect(r.status).toBe(3);
    expect(r.stdout).toContain('SECRET-SCAN-ERROR read');
    expect(r.stdout).not.toContain('SECRET-SCAN clean');
  });
  test('a hit names the file and kind only; a missing path is a failure, never clean', () => {
    const d = join(dir, 'scan');
    mkdirSync(d);
    const secret = ['AGE-SECRET-KEY-1', 'QWERTYUIOPASDFGHJKLZXCVBNM'].join('');
    writeFileSync(join(d, 'a.sh'), `x=${secret}\n`);
    const hit = spawnSync('bash', [SCAN_SCRIPT, d], { encoding: 'utf8' });
    expect(hit.status).toBe(4);
    expect(hit.stdout).toContain('age-identity');
    expect(hit.stdout).not.toContain(secret);
    rmSync(join(d, 'a.sh'));
    writeFileSync(join(d, 'b.sh'), 'echo ok\n');
    const clean = spawnSync('bash', [SCAN_SCRIPT, d], { encoding: 'utf8' });
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain('SECRET-SCAN clean files=1');
    const missing = spawnSync('bash', [SCAN_SCRIPT, join(dir, 'nope')], { encoding: 'utf8' });
    expect(missing.status).toBe(2);
  });
});

describe('hq-cloud-tailnet-join.sh (DR-GOLDEN-DAILY-REVIVE)', () => {
  const JOIN = join(import.meta.dir, 'hq-cloud-tailnet-join.sh');
  // A fake guest: gcloud runs the --command locally · sudo drops to the fake HQ user · tailscale and ssh are recorded.
  function guest(o: { restore?: boolean; key?: boolean; ts?: boolean; ssh?: boolean; decisions?: boolean } = {}) {
    const g = mkdtempSync(join(dir, 'guest-')); const bin = join(g, 'bin'); const tools = join(g, 'home', 'u1', 'hq', 'seat-state', 'OP', 'dr-1213', 'tools');
    mkdirSync(bin, { recursive: true }); mkdirSync(tools, { recursive: true }); mkdirSync(join(g, 'home', 'u1', '.elanous'), { recursive: true });
    if (o.decisions !== false) mkdirSync(join(g, 'dream', '.elanous-hq', 'dr', 'decisions'), { recursive: true });
    const sh = (p: string, body: string) => { writeFileSync(p, `#!/bin/bash\n${body}\n`); chmodSync(p, 0o755); };
    const secrets = o.key === false ? '{"secrets":{}}' : '{"secrets":{"TAILSCALE_AUTHKEY":{"value":"tskey-auth-NEVERPRINTED"}}}';
    sh(join(tools, 'cred-restore.sh'), `echo "$@" > "$G/restore.args"; ${o.restore === false ? 'exit 3' : `printf '%s' '${secrets}' > "$G/home/u1/.elanous/secrets.json"`}`);
    sh(join(bin, 'gcloud'), 'c=""; while [ $# -gt 0 ]; do [ "$1" = --command ] && { c=$2; shift; }; shift; done; echo "$c" >> "$G/cmds.log"; bash -c "$c"');
    sh(join(bin, 'sudo'), 'while [ $# -gt 0 ]; do case $1 in -u) shift 2;; -H) shift;; *) break;; esac; done; HOME=$G/home/u1 PATH=$G/bin:$PATH exec "$@"');
    sh(join(bin, 'bash'), 'a=(); for x in "$@"; do [ "$x" = -lc ] && x=-c; a+=("$x"); done; exec /bin/bash "${a[@]}"');   // keep the fake PATH in login shells
    sh(join(bin, 'tailscale'), `for a in "$@"; do case $a in --auth-key=file:*) f=\${a#--auth-key=file:}; cp "$f" "$G/ts.key"; echo "$f" > "$G/ts.path";; esac; done; echo "$@" > "$G/ts.args"; ${o.ts === false ? 'exit 1' : 'exit 0'}`);
    sh(join(bin, 'ssh'), `while [ $# -gt 0 ]; do case $1 in -o) shift 2;; -*) shift;; *) h=$1; shift; break;; esac; done; echo "$h" > "$G/ssh.host"; ${o.ssh === false ? 'exit 255' : 'HOME=$G/dream bash -c "$*"'}`);
    const r = spawnSync('/bin/bash', [JOIN, 'hq-cloud'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, G: g,
      DR_JOIN_HOME_ROOT: join(g, 'home'), DR_JOIN_PROJECT: 'p', DR_JOIN_ZONE: 'z', DR_JOIN_USER: 'u1', DR_JOIN_HQD: 'hq', DR_DREAM: 'fake-dream' }, timeout: 30_000 });
    const read = (f: string) => existsSync(join(g, f)) ? readFileSync(join(g, f), 'utf8') : '';
    return { rc: r.status, last: JSON.parse((r.stdout ?? '').trim().split('\n').pop() || '{}'), out: (r.stdout ?? '') + (r.stderr ?? ''), read };
  }
  test('restores only ssh ⊕ vault (no owner copies), joins with the vault key from a 0600 file, then proves the decision pull path', () => {
    const r = guest();
    expect(r.rc).toBe(0);
    expect(r.last).toMatchObject({ joined: true, pull: true, step: 'ok' });
    expect(r.read('restore.args')).toContain('--only ssh,eln-vault --identity gsm --source gcs --skip-owner');
    expect(r.read('ts.key')).toBe('tskey-auth-NEVERPRINTED');
    expect(r.read('ts.args')).toContain('--hostname=hq-cloud');
    expect(existsSync(r.read('ts.path').trim())).toBe(false);          // the key file is gone
    expect(r.read('ssh.host').trim()).toBe('fake-dream');
    for (const leak of [r.out, r.read('cmds.log'), r.read('ts.args')]) expect(leak).not.toContain('NEVERPRINTED');
  });
  test('each failing step is reported and is not a join', () => {
    expect(guest({ restore: false }).last).toMatchObject({ joined: false, pull: false, step: 'restore' });
    expect(guest({ key: false }).last).toMatchObject({ joined: false, step: 'tailscale' });
    expect(guest({ ts: false }).last).toMatchObject({ joined: false, step: 'tailscale' });
    expect(guest({ ssh: false }).last).toMatchObject({ joined: true, pull: false, step: 'pull' });
    const noDir = guest({ decisions: false });
    expect(noDir.rc).toBe(1);
    expect(noDir.last).toMatchObject({ pull: false, step: 'pull' });
  });
});

// Keep the board evidence command inclusive of the scheduled recipe and the disk swap.
import '../../src/ux-sim/sim-world/supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF.sim.test.js';
