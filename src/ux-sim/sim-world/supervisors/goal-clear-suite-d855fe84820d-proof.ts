// Partial CLEAR-SUITE proof: the golden bake exercises the real script with the external gcloud device faked.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sourceIdentifierInventory } from '../../../autopilot/discovery/source-identifiers.js';
import { WORKER_OUTPUT } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { checkImage } from '../../../../scripts/dr/golden-worker.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-SUITE-D855FE84820D-PROOF',
  title: 'Golden bake verifies a complete fake worker without accepting an unread probe',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const home = join(ctx.universeRoot, 'home');
    const tmp = join(ctx.universeRoot, 'tmp');
    mkdirSync(home, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
      ELANOUS_STATE_DIR: join(ctx.universeRoot, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', TMPDIR: tmp };
    const bake = spawnSync(process.execPath, ['test', 'scripts/dr/hq-golden-bake.test.ts', '-t',
      'G4: a clean bake ships the DR tools and the secret scanner to the builder'],
      { cwd: root, env, encoding: 'utf8', timeout: 90_000 });
    assert.equal(bake.status, 0, `real bake test failed: ${bake.error?.message ?? ''} ${bake.stdout} ${bake.stderr}`);
    assert.match(bake.stderr + bake.stdout, /1 pass/);
    const docs = spawnSync(process.execPath, ['test', 'scripts/docs-lint.test.ts'],
      { cwd: root, env, encoding: 'utf8', timeout: 55_000 });
    assert.equal(docs.status, 0, `real docs lint test failed: ${docs.error?.message ?? ''} ${docs.stdout} ${docs.stderr}`);
    assert.match(docs.stderr + docs.stdout, /1 pass/);
    const archive = spawnSync(process.execPath, ['test', 'src/webclone/archive-run.test.ts', '-t',
      'Chrome 없이도 미러를 보존하고 캡처 실패를 명시한다'],
      { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(archive.status, 0, `real archive test failed: ${archive.error?.message ?? ''} ${archive.stdout} ${archive.stderr}`);
    assert.match(archive.stderr + archive.stdout, /1 pass/);
    const mail = spawnSync(process.execPath, ['test', 'src/repl/ops-msg-bridge.test.ts', '-t',
      'REPL 우편 브리지는 생산 MsgStore의 게시·조회·ack만 열고 다른 도구는 거부한다'],
      { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(mail.status, 0, `real REPL mail test failed: ${mail.error?.message ?? ''} ${mail.stdout} ${mail.stderr}`);
    assert.match(mail.stderr + mail.stdout, /1 pass/);
    const gc = spawnSync(process.execPath, ['test', 'src/harness/harness-gc.test.ts', '-t',
      'discovery checks the deadline between reads and reports the walk as stopped, keeping what it read'],
      { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(gc.status, 0, `real GC discovery test failed: ${gc.error?.message ?? ''} ${gc.stdout} ${gc.stderr}`);
    assert.match(gc.stderr + gc.stdout, /1 pass/);
    const unread = mkdtempSync(join(tmp, 'unread-source-'));
    try {
      symlinkSync('missing-source', join(unread, 'broken.ts'));
      assert.throws(() => sourceIdentifierInventory(unread, new Set(), new Set()), 'unread source must fail even with no targets');
    } finally {
      rmSync(unread, { recursive: true, force: true });
    }
    const probe = spawnSync('bash', ['-c', WORKER_OUTPUT], { env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(probe.status, 0);
    const now = Date.now();
    const missing = checkImage(probe.stdout.replace('mirror_clean=ok\n', ''), Math.floor(now / 1000), '0.4.14', now);
    assert.equal(missing.failed.includes('mirror_clean'), true, 'unread mirror must remain a failure');
    const docsOptIn = spawnSync(process.execPath, ['test', 'scripts/docs-lint.test.ts', '-t',
      'docs lint의 코드 식별자 대조는 opt-in이며 기본 출력 계약을 보존한다'],
      { cwd: root, env, encoding: 'utf8', timeout: 55_000 });
    assert.equal(docsOptIn.status, 0, `real docs lint opt-in test failed: ${docsOptIn.error?.message ?? ''} ${docsOptIn.stdout} ${docsOptIn.stderr}`);
    assert.match(docsOptIn.stderr + docsOptIn.stdout, /1 pass/);
    const dailyRevive = spawnSync(process.execPath, ['test', 'scripts/dr/hq-golden-bake.test.ts', '-t',
      'DR-GOLDEN-DAILY-REVIVE: replace only a verified standby disk'],
      { cwd: root, env, encoding: 'utf8', timeout: 240_000 });
    assert.equal(dailyRevive.status, 0, `real daily revive test failed: ${dailyRevive.error?.message ?? ''} ${dailyRevive.stdout} ${dailyRevive.stderr}`);
    assert.match(dailyRevive.stderr + dailyRevive.stdout, /1 pass/);
    ctx.recorder.event('clear-suite.dr', { bake: 'passed', docsLint: 'passed', archive: 'passed', replMail: 'passed', gcDiscovery: 'passed', unreadMirror: 'rejected', scope: 'DR, docs lint, archive, REPL mail and GC discovery subset only' });
    return { ok: true };
  },
}];
