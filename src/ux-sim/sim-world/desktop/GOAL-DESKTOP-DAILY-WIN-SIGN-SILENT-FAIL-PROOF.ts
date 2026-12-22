import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { decodePowerShellCommand, runDesktopWinSign, windowsSignPolicy } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { createRun, loadRun, readLedger, resumeFrom, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { setupCase } from '../release/desktop-win-sign-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL-PROOF',
  title: 'Daily Windows signing retains the build error and posts one blocker per cause',
  async run(ctx) {
    const root = ctx.universeRoot;
    const plan = parse(readFileSync(new URL('../../../../graphs/policies/release-desktop-steps.yaml', import.meta.url), 'utf8'));
    const [build, sign, stage, publish] = plan.steps.map((s: { id: string }) => s.id);
    const version = loadFeedPolicy().windows_first_stable;
    const { context, caseDir } = setupCase(root, 'candidate', version, 'release-loop', sign);
    const prepared = join(caseDir, 'prepared');
    const cut = join(root, 'cut.sha');
    writeFileSync(cut, String(context.outputs[build]!.commit));
    const now = new Date('2026-12-18T08:06:00Z');
    const clock = { rehearsalAt: '2026-12-17T23:00Z', cutAt: '2026-12-18T00:00Z', publishAt: '2026-12-18T07:00Z' };
    const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
    const state = createRun(root, { version, quick: true, clock, prepDir: prepared }, now, planOptions);
    for (const [id, step] of Object.entries(state.steps)) {
      if (![sign, stage, publish].includes(id)) step.status = 'done';
    }
    saveRun(root, state);

    const policy = windowsSignPolicy();
    const facts = { hosts: [{ host: 'fixture-' + ctx.seed, roles: [], tags: [policy.host_role],
      health: 'healthy', state: 'active', registryHealth: 'ready' }] } as unknown as ResourceFacts;
    const secret = 'private-fixture-' + ctx.seed;
    const cards: string[] = [];
    const jobs: Array<() => Promise<void>> = [];
    let failure = 'error: certificate unavailable';
    let builds = 0;
    const deps: ExecDeps = {
      stateRoot: root, planOptions, now: () => now, mode: () => 'live',
      probes: {} as ExecDeps['probes'], detect: async () => null, alive: () => false,
      post(to, _kind, body) {
        if (to === 'OP') cards.push(body);
        return 'fixture-' + cards.length;
      },
      start(step, cmd, logPath, rcPath) {
        assert.equal(step.id, sign);
        assert.ok(cmd.includes(plan.command) && cmd.includes(sign));
        jobs.push(async () => {
          const logs = dirname(rcPath);
          writeFileSync(join(logs, 'verify.rc'), '0');
          writeFileSync(join(logs, build + '.rc'), '0');
          writeFileSync(join(logs, build + '.output.json'), JSON.stringify(context.outputs[build]));
          const rc = await runDailyDesktopCli([step.id, version, prepared, cut], join(logs, sign + '.receipt.json'), {
            logError: line => writeFileSync(logPath, line + '\n', { flag: 'a' }),
            sign: visit => runDesktopWinSign(visit, { facts, run(program, args) {
              let stdout = '';
              if (program === 'eln') stdout = policy.secret_names.map(key => `export ${key}='${secret}'`).join('\n');
              if (program === 'git') writeFileSync(args[args.indexOf('-o') + 1]!, 'archive');
              if (program === 'ssh') {
                const script = decodePowerShellCommand(args[args.indexOf('-EncodedCommand') + 1]!);
                if (script.includes('PHASE=preflight')) stdout = JSON.stringify({ dpapi: true, logonType: 'interactive', next: 'direct' });
                if (script.includes('PHASE=build')) {
                  builds++;
                  return { status: 1, stdout, stderr: 'progress\n'.repeat(100) + secret + '\n' + failure + '\nerror: build exited 1' };
                }
              }
              return { status: 0, stdout, stderr: '' };
            } }),
          });
          writeFileSync(rcPath, String(rc));
        });
        return process.pid;
      },
    };
    for (const [attempt, expected] of [1, 1, 2].entries()) {
      if (attempt) resumeFrom(root, version, sign, 'fixture', now, planOptions);
      if (attempt === 2) failure = 'error: disk full';
      await tickRelease(version, deps);
      assert.equal(jobs.length, 1);
      await jobs.shift()!();
      await tickRelease(version, deps);
      assert.equal(builds, attempt + 1);
      const rows = readLedger(root, version);
      const failed = rows.filter(r => r.kind === 'step-failed' && r.step === sign).at(-1)!;
      assert.ok(String(failed.cause).includes(failure), String(failed.cause));
      assert.equal(failed.windowsSigned, 'unsigned');
      assert.equal(loadRun(root, version)?.hardStop, null);
      assert.equal(rows.filter(r => r.kind === 'windows-held' && r.step === sign).length, attempt + 1);
      assert.equal(cards.length, expected);
      assert.equal(rows.filter(r => r.kind === 'card' && r.step === sign).length, expected);
      assert.ok(cards.at(-1)!.includes(failure) && cards.at(-1)!.includes('windows-signed=unsigned'));
      assert.ok(!JSON.stringify([rows, cards]).includes(secret));
      ctx.recorder.event('daily-windows-blocker', { attempt, cause: failed.cause, cards: cards.length });
    }
    const receipt = join(runDir(root, version), 'logs', sign + '.receipt.json');
    for (const expected of ['missing', 'signed']) {
      const exit = await runDailyDesktopCli([sign, version, prepared, cut], receipt, {
        logError() {},
        sign: async () => {
          if (expected === 'missing') throw new Error('Signing process unavailable');
          return {
            version, commit: String(context.outputs[build]!.commit), outcome: 'ok', verdict: 'pass',
            signed: true, signing: 'mac-ad-hoc/windows-signed', hostRole: policy.host_role, host: null,
            assetsDir: caseDir, unsignedAssetsDir: caseDir, unsignedAssets: [],
            assets: [{ name: 'fixture.exe', path: join(caseDir, 'fixture.exe'), sha256: 'a'.repeat(64) }],
            verification: { signature: 'valid', timestamped: true, publisherCn: 'Fixture', sha256: 'a'.repeat(64) },
            remoteCleaned: true, summary: 'Verified',
          };
        },
      });
      assert.equal(exit, expected === 'signed' ? 0 : 1);
      assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).windowsSigned, expected);
    }
    return { ok: true };
  },
}];
