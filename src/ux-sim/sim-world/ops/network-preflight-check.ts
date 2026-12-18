import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { embed, PS1 } from '../../../../scripts/network-preflight-embed.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { preflightPolicy, runNetworkPreflight, type FetchLike, type PreflightReport } from '../../../cli/network-preflight.js';
import { judge } from '../desktop/NETWORK-PREFLIGHT-CHECK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-NETWORK-PREFLIGHT',
  title: 'Doctor network reports firewall blocks, slow connections and proxy interception with recovery options',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'doctor');
    const calls: string[] = [];
    const firewall: FetchLike = async (url, init) => {
      const host = new URL(url).hostname;
      calls.push([init.method, init.redirect, host].join(' '));
      if (host === 'registry.npmjs.org' || host === 'updates.elanous.ai') {
        throw new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      }
      return { status: 200 };
    };
    const deps = { fetchImpl: firewall, env: {}, platform: 'linux', now: () => 0 } as const;
    const program = new Command();
    const codes: number[] = [];
    const output: string[] = [];
    registerDoctorCommand(program, {
      out: { log: line => output.push(line) }, err: { error: line => { throw new Error(line); } },
      setExitCode: code => codes.push(code), networkPreflight: () => runNetworkPreflight(deps),
    });
    await program.parseAsync(['doctor', 'network', '--save', dir], { from: 'user' });
    assert.deepEqual(codes, [1]);
    assert.deepEqual(calls.sort(), [
      'api.openai.com', 'auth.openai.com', 'chatgpt.com', 'github.com', 'grant.elanous.ai',
      'objects.githubusercontent.com', 'registry.npmjs.org', 'release-assets.githubusercontent.com', 'updates.elanous.ai',
    ].map(host => 'HEAD manual ' + host));
    const report: PreflightReport = JSON.parse(readFileSync(join(dir, 'network-preflight.json'), 'utf8'));
    assert.equal(judge(report), null);
    assert.equal(report.results.filter(r => r.status === 'pass').length, 7);
    for (const row of report.results.filter(r => r.status === 'blocked')) {
      assert.deepEqual(row.alternatives.filter(a => a.available).map(a => a.id), ['github-mirror', 'kit']);
    }
    const summary = readFileSync(join(dir, 'network-preflight.txt'), 'utf8');
    for (const line of ['Domains: updates.elanous.ai, registry.npmjs.org', '허용 대상 도메인: updates.elanous.ai, registry.npmjs.org']) {
      assert.ok(summary.split('\n').includes(line) && output[0]?.split('\n').includes(line));
    }
    ctx.recorder.event('doctor.network.firewall', { blocked: report.blocked });

    const policy = preflightPolicy();
    const bare = { ...policy, targets: policy.targets.map(t => ({ ...t, alternatives: [] })) };
    assert.match(judge(await runNetworkPreflight({ ...deps, policy: bare })) ?? '', /no usable alternative/);

    // One target keeps the fake elapsed time independent of concurrent probe ordering.
    const updates = { ...policy, targets: policy.targets.filter(t => t.id === 'updates-cdn').map(t => ({ ...t, alternatives: ['kit'] })) };
    let time = 0;
    const slow = await runNetworkPreflight({
      policy: updates, platform: 'linux', env: { HTTPS_PROXY: 'http://proxy.test:8080' },
      now: () => time, fetchImpl: async () => { time = 3000; return { status: 200 }; },
    });
    assert.deepEqual(slow.slow, ['updates-cdn']);
    assert.equal(slow.results[0]?.ms, 3000);
    assert.equal(slow.results[0]?.alternatives[0]?.available, true);
    assert.ok(slow.itRequest?.en.endsWith('Domains: updates.elanous.ai'));
    assert.equal(slow.proxy.detected, true);
    const proxy = await runNetworkPreflight({ ...deps, fetchImpl: async url => {
      if (new URL(url).hostname === 'github.com') throw new Error('SELF_SIGNED_CERT_IN_CHAIN');
      return { status: 407 };
    } });
    assert.equal(proxy.blocked.length, 9);
    assert.equal(proxy.results.find(r => r.id === 'updates-cdn')?.reason, 'HTTP 407 (proxy sign-in required)');
    assert.equal(proxy.results.find(r => r.id === 'github-mirror')?.tlsInterception, true);
    assert.equal(proxy.code, 'NET_TLS_INTERCEPTED');
    ctx.recorder.event('doctor.network.proxy', { slow: slow.slow, code: proxy.code });

    const script = readFileSync(PS1, 'utf8');
    const yaml = readFileSync(join(import.meta.dir, '../../../../graphs/policies/network-preflight.yaml'), 'utf8');
    assert.ok(embed(script, yaml) === script, 'Regenerate the standalone policy with bun scripts/network-preflight-embed.ts');
    const stale = script.replace('registry.npmjs.org', 'stale.invalid');
    assert.ok(embed(stale, yaml) !== stale, 'Stale embedded target went undetected');
    ctx.recorder.event('doctor.network.policy', { staleDetected: true });
    return { ok: true };
  },
}];
