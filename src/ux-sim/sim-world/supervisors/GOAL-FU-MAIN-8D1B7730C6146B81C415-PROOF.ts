import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adapterJournal, measureAdapter } from '../../../land-graph/machine-adapter-retry.js';
import { policy } from '../../../land-graph/machine-bundles.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { simWorldScenarios as landScenarios } from '../land/fu-edge-machine-bundle-retry-cap-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-8D1B7730C6146B81C415-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-C1 stays green and fails without Windows fallback',
  async run(ctx) {
    const scenario = landScenarios.find(s => s.id === 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-C1');
    if (!scenario) {
      return simWorldFailure('FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-C1 scenario missing', 'missing-scenario');
    }

    const c1Root = join(ctx.universeRoot, 'c1');
    mkdirSync(c1Root, { recursive: true });
    const c1Outcome = await scenario.run({ ...ctx, universeRoot: c1Root });
    if (!c1Outcome.ok) {
      return c1Outcome;
    }

    // E1 negative control: without the Windows fallback repair, an adapter execution failure leaves the item unmeasured (not 'pass').
    const e1Root = join(ctx.universeRoot, 'e1');
    const e1Repo = join(e1Root, 'repo');
    mkdirSync(e1Repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: e1Repo, encoding: 'utf8' }).trim();
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(e1Repo, file)), { recursive: true });
      writeFileSync(join(e1Repo, file), text);
    };
    git('init', '-q');
    put('src/platform/win-device.ts', 'export const device = true;');
    git('add', '.');
    git('commit', '-qm', 'native');
    const head = git('rev-parse', 'HEAD');
    const adapter = join(e1Root, policy.adapter);
    mkdirSync(dirname(adapter), { recursive: true });
    writeFileSync(adapter, '#!/bin/sh\nexit 1\n');
    chmodSync(adapter, 0o755);

    const item = { key: 'windows/201/' + head, topic: 'windows', number: 201, head, files: ['src/platform/win-device.ts'], title: 'native' };
    const withoutFallback = measureAdapter(e1Root, e1Repo, 'windows', [item], () => Date.parse('2026-12-23T01:00:00Z'));
    const e1Rows = readFileSync(adapterJournal(e1Root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const maxAttempts = runnerPolicy().max_attempts;

    ctx.recorder.event('fu-main-8d1b7730.proof', {
      c1Ok: c1Outcome.ok,
      withoutFallbackResult: withoutFallback[item.key] ?? null,
      e1Reasons: e1Rows.map(r => r.reason),
      maxAttempts,
    });

    if (withoutFallback[item.key] === 'pass') {
      return simWorldFailure('negative control unexpectedly passed without fallback', JSON.stringify(withoutFallback));
    }
    if (!e1Rows.some(r => r.reason === 'adapter-error' && r.attempt === 1)) {
      return simWorldFailure('negative control did not journal adapter-error', JSON.stringify(e1Rows));
    }
    if (maxAttempts !== 3) {
      return simWorldFailure(`expected max_attempts 3, got ${maxAttempts}`, String(maxAttempts));
    }

    return { ok: true };
  },
}];
