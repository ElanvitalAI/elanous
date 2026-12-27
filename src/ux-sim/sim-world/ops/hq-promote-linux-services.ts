import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promoteHq } from '../../../hq/promote.js';
import { checkStandbyServicePlists } from '../../../hq/standby-services.js';
import { sshServiceController, transferHq } from '../../../hq/transfer.js';
import { fileLeaseStore, parseLease, serializeLease } from '../../../hq/lease.js';
import { judgeCell, type ReceiptFacts } from '../../../judge-butler/done-when.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { isSavedReviewReusable } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario } from '../types.js';

const labels = ['com.elanous.postoffice', 'com.elanous.nexus', 'com.elanous.train-manager', 'com.elanous.telegram'];
const cellId = 'HQ-PROMOTE-LINUX-SERVICES';

interface HandbackDevice {
  merged: boolean;
  head: string;
  receipt: ReceiptFacts | null;
  review: Record<string, unknown> | null;
}

/** The device is synthetic; the collector, baseline judgment and review receipt rules are production code. */
export function handbackVerified(device: HandbackDevice): boolean {
  const pr = 123;
  const cell = { id: cellId, status: 'yellow', evidence: '#123' };
  const facts = collectPrFacts([pr], {
    merged: device.merged ? new Map([[pr, 'b'.repeat(40)]]) : new Map(),
    landedHead: () => device.head,
    prMeta: () => ({ head: device.head, files: ['src/hq/promote.ts'], title: 'Fix HQ services', body: `칸: ${cellId}` }),
    receipt: () => device.receipt,
    security: () => [],
    cells: [cell],
  });
  const review = device.review;
  return judgeCell(cell, facts).kind === 'sign'
    && !!review && String(review.pr) === String(pr) && review.headCommit === device.head
    && review.verdict === 'pass' && Array.isArray(review.mustFix) && review.mustFix.length === 0
    && typeof review.author === 'string' && review.author.length > 0
    && typeof review.reviewer === 'string' && review.reviewer.length > 0 && review.reviewer !== review.author
    && review.modelStarted !== false && review.liveModelCalls !== 0
    && review.reviewer !== 'OP-waiver' && isSavedReviewReusable(review).reusable;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-PROMOTE-LINUX-SERVICES',
  title: 'HQ promotion checks platform services and independent handback evidence',
  async run(ctx) {
    for (const platform of ['Linux', 'Darwin'] as const) {
      ctx.recorder.step(platform);
      const root = join(ctx.universeRoot, platform);
      const bin = join(root, 'bin');
      const home = join(root, 'home');
      const dir = join(home, platform === 'Linux' ? '.config/systemd/user' : 'Library/LaunchAgents');
      const log = join(root, 'calls');
      mkdirSync(bin, { recursive: true });
      mkdirSync(dir, { recursive: true });
      const executable = (name: string, body: string) => {
        const file = join(bin, name);
        writeFileSync(file, `#!/bin/sh\n${body}\n`);
        chmodSync(file, 0o755);
      };
      executable('uname', `echo ${platform}`);
      executable('systemctl', 'echo "systemctl $*" >> "$SIM_LOG"; case "$*" in *is-enabled*) if [ -f "$SIM_MASK" ]; then echo masked; else echo not-found; exit 4; fi; exit 1;; *mask*) touch "$SIM_MASK";; *is-active*) exit 1;; *start*) if [ -f "$SIM_FAIL" ]; then echo "startup failed" >&2; exit 1; fi;; esac');
      executable('launchctl', 'echo "launchctl $*" >> "$SIM_LOG"; case "$1" in print) exit 1;; bootstrap) if [ -f "$SIM_FAIL" ]; then echo "startup failed" >&2; exit 1; fi;; esac');
      const extension = platform === 'Linux' ? '.service' : '.plist';
      for (const label of labels) writeFileSync(join(dir, label + extension), 'ELANOUS_STATE_DIR=standby\n');
      const run = (host: string, script: string) => {
        const p = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, SIM_LOG: log, SIM_FAIL: join(root, 'fail'), SIM_MASK: join(root, `masked-${host}`) } });
        return { status: p.status, stdout: p.stdout ?? '', stderr: p.stderr ?? '' };
      };
      const checked = checkStandbyServicePlists({ host: 'standby', run });
      ctx.recorder.event('services.check', { platform, ok: checked.ok, count: checked.present.length });
      if (!checked.ok || checked.present.length !== 4) return { ok: false, reason: 'service declarations', diff: `${platform}: expected four service declarations; ${checked.measurement}` };
      const preflightRunner = { lease: () => ({ holder: 'standby', generation: 1, expired: false }), run: (host: string, script: string) => script.includes('unsupported service platform') ? run(host, script) : { status: 0, stdout: script.includes('hq promote --help') ? 'host=standby' : '', stderr: '' } };
      const preflight = promoteHq('standby', false, preflightRunner, { checkStandbyPlists: true });
      const line = preflight.lines.find(item => item.step === 'preflight standby service plists');
      ctx.recorder.event('services.preflight', { platform, status: line?.status });
      if (line?.status !== 'done') return { ok: false, reason: 'service preflight', diff: `${platform}: standby preflight was not done` };
      const exerciseTransfer = (failure: boolean) => {
        const now = 1796000000;
        const store = fileLeaseStore(join(root, failure ? 'fail-lease.json' : 'ok-lease.json'), () => now);
        store.cas(null, serializeLease({ holder: 'primary', generation: 1, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
        const transferRun = (host: string, script: string) => {
          const current = parseLease(store.read().raw);
          if (script.includes('python3 -')) return { status: 0, stdout: host, stderr: '' };
          if (script.includes('fence-audit --json')) return { status: 0, stdout: '*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n', stderr: '' };
          if (script.startsWith('elanous hq fence --role cron --')) return { status: 0, stdout: current?.holder === host ? `HQ_FENCE_ALLOWED:${current.generation}` : 'HQ_FENCE_SKIPPED', stderr: '' };
          if (script.includes('lease release')) return { status: 0, stdout: JSON.stringify({ ok: true, record: current }), stderr: '' };
          if (script.includes('lease acquire')) {
            const next = { holder: 'standby', generation: 2, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 };
            store.cas(store.read().raw, serializeLease(next));
            return { status: 0, stdout: JSON.stringify({ ok: true, record: next }), stderr: '' };
          }
          throw new Error(`unexpected transfer command: ${script}`);
        };
        const managerRun = (host: string, script: string) => run(host, script);
        const promoteRunner = {
          lease: () => ({ holder: 'standby', generation: 2, expired: false }),
          run: (host: string, script: string) => {
            if (script.includes('unsupported service platform')) return run(host, script);
            let stdout = 'OK';
            if (script.includes('hq promote --help')) stdout = 'host=standby';
            else if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) stdout = JSON.stringify({ ok: true, tag: 't1', stale: false, ageSeconds: 1, dbs: 1, dbsOk: 1, lint: 0 });
            else if (script.includes('s.bind(("127.0.0.1", 31416))') && !script.includes('nexus run')) stdout = 'port=31416 available';
            else if (script.includes('HQ_PROMOTE_MIRROR_TAG=')) stdout = 'promotion files=3 bytes=12B mirror=t1';
            else if (script.includes("config['hq'] = hq")) stdout = 'hq.hostName=standby';
            else if (script.includes('nexus run')) stdout = 'health=200 port=31416 pid=42 listener_pid=42';
            else if (script.includes('steward mode rescue')) stdout = '{"mode":"rescue"}';
            return { status: 0, stdout, stderr: '' };
          },
        };
        return transferHq('promote', true, {
          store, run: transferRun, home: 'primary', standby: 'standby', journalDir: join(root, 'journal'),
          confirm: () => true, mirrorCheck: () => ({ ok: true, measurement: 'fresh' }), reallocatePools: () => 0,
          promote: host => promoteHq(host, true, promoteRunner, { checkStandbyPlists: true }),
          services: sshServiceController(managerRun),
        });
      };
      const success = exerciseTransfer(false);
      ctx.recorder.event('services.transfer', { platform, ok: success.ok, steps: success.steps });
      if (!success.ok) return { ok: false, reason: 'promotion startup', diff: `${platform}: ${JSON.stringify(success.steps.at(-1))}` };
      writeFileSync(join(root, 'fail'), 'fail');
      const failedTransfer = exerciseTransfer(true);
      unlinkSync(join(root, 'fail'));
      const failedStep = failedTransfer.steps.find(step => step.step === '⑧b bootstrap target services');
      ctx.recorder.event('services.transfer-failure', { platform, ok: failedTransfer.ok, step: failedStep });
      if (failedTransfer.ok || failedStep?.status !== 'failed' || !failedStep.measurement.includes('startup failed')) return { ok: false, reason: 'promotion startup failure', diff: `${platform}: ${JSON.stringify(failedStep)}` };
      const controller = sshServiceController(run);
      for (const label of labels) {
        if (!controller.plistExists?.('standby', label) || controller.isLoaded('standby', label)) return { ok: false, reason: 'service check', diff: `${platform}: ${label} declaration or inactive check failed` };
        const started = controller.bootstrap('standby', label, `$HOME/Library/LaunchAgents/${label}.plist`);
        if (!started.ok) return { ok: false, reason: 'service startup', diff: `${platform}: ${label} did not start: ${started.detail}` };
      }
      const calls = readFileSync(log, 'utf8');
      for (const label of labels) {
        const start = platform === 'Linux' ? `systemctl --user start ${label}.service` : `/${label}.plist`;
        if (!calls.includes(start)) return { ok: false, reason: 'service manager', diff: `${platform}: missing ${start}` };
      }
      unlinkSync(join(dir, labels[0] + extension));
      const missing = checkStandbyServicePlists({ host: 'standby', run });
      if (missing.ok || !missing.measurement.includes('missing=com.elanous.postoffice')) return { ok: false, reason: 'missing declaration', diff: `${platform}: missing declaration was not identified` };
      const missingPreflight = promoteHq('standby', true, preflightRunner, { checkStandbyPlists: true });
      const missingLine = missingPreflight.lines.find(item => item.step === 'preflight standby service plists');
      ctx.recorder.event('services.missing-preflight', { platform, ok: missingPreflight.ok, status: missingLine?.status, measurement: missingLine?.measurement });
      if (missingPreflight.ok || missingLine?.status !== 'failed' || !missingLine.measurement.includes('missing=com.elanous.postoffice')) return { ok: false, reason: 'missing preflight', diff: `${platform}: missing declaration did not fail preflight` };
      const missingStart = controller.bootstrap('standby', labels[0], `$HOME/Library/LaunchAgents/${labels[0]}.plist`);
      if (missingStart.ok || !missingStart.detail.includes('missing: com.elanous.postoffice')) return { ok: false, reason: 'missing declaration startup', diff: `${platform}: missing startup declaration was not identified` };
      writeFileSync(join(root, 'fail'), 'fail');
      const failed = controller.bootstrap('standby', labels[1], `$HOME/Library/LaunchAgents/${labels[1]}.plist`);
      ctx.recorder.event('services.failure', { platform, missing: missing.measurement, startup: failed.detail });
      if (failed.ok || failed.detail !== 'startup failed') return { ok: false, reason: 'startup failure', diff: `${platform}: startup failure was not reported clearly` };
    }
    const head = 'a'.repeat(40);
    const device: HandbackDevice = {
      merged: true, head,
      receipt: { head, dir: 'PREGATE-GREEN/123-aaaaaaaaaaaa', focusedFiles: 1, focused: { pass: 1, fail: 0 } },
      review: { pr: '123', headCommit: head, reviewed: true, verdict: 'pass', mustFix: [], reviewInputChars: 1000, reviewDurationMs: 1000, author: 'implementer', reviewer: 'independent-reviewer' },
    };
    const evidenceFile = join(ctx.universeRoot, 'handback-device.json');
    const check = (value: HandbackDevice) => {
      writeFileSync(evidenceFile, JSON.stringify(value));
      return handbackVerified(JSON.parse(readFileSync(evidenceFile, 'utf8')) as HandbackDevice);
    };
    const verdicts = [check(device), check({ ...device, merged: false }), check({ ...device, receipt: null }),
      check({ ...device, receipt: { ...device.receipt!, head: 'b'.repeat(40) } }),
      check({ ...device, review: null }), check({ ...device, review: { ...device.review!, headCommit: 'b'.repeat(40) } }),
      check({ ...device, review: { ...device.review!, reviewer: 'implementer' } }),
      check({ ...device, review: { ...device.review!, pr: '124' } })];
    ctx.recorder.event('handback.synthetic-judge', { verdicts });
    if (JSON.stringify(verdicts) !== JSON.stringify([true, false, false, false, false, false, false, false])) return { ok: false, reason: 'handback judge', diff: `unexpected synthetic handback verdicts: ${verdicts.join(',')}` };
    return { ok: true };
  },
}];
