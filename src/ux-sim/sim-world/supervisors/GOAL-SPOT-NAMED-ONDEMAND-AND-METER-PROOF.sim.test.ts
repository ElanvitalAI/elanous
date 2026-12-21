import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers';
import { nodeFacts, nodeLaunch } from '../../../res-graphs/spot-workers';
import { loadVmRosterPolicy, rosterCollect, rosterReport, type RosterDeps } from '../../../res-graphs/vm-roster';
import { monthSpendUsd } from '../../../res-graphs/vm-autoscale';

for (const miss of ['stock', 'price']) test('SPOT-NAMED-ONDEMAND: ' + miss + ' miss cannot purchase fixed capacity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-miss-'));
  const w = spotWorld(dir);
  try {
    w.setPressure(true);
    const d = w.deps();
    const call = d.spot.bind(d);
    const markets: unknown[] = [];
    d.spot = (step, host, args) => {
      if (step === 'price' && miss === 'price') return { status: 0, stdout: '{"usd":null}', stderr: '' };
      if (step === 'launch') {
        markets.push(args?.market);
        if (args?.market === 'spot') return { status: 4, stdout: '', stderr: 'no stock' };
      }
      return call(step, host, args);
    };
    await nodeFacts(d);
    const out = await nodeLaunch(d);
    expect(markets).not.toContain('on-demand');
    expect(markets.includes('spot')).toBe(miss === 'stock');
    expect(out.outcome).toBe('none');
    expect(w.meter).toEqual([]);
  } finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
});

test('SPOT-METER-ZERO-COST: one hour of launch quotes reaches TODAY and is charged once in Guardian pace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-cost-'));
  const w = spotWorld(dir);
  try {
    w.setPressure(true);
    await w.walk('guardian-spot-workers');
    const worker = w.fleet().workers[0]!;
    const quote = w.meter[0]!.hourlyUsd as number;
    expect(Math.sign(quote)).toBe(1);
    const policy = loadVmRosterPolicy();
    // Exercise the actual AWS Name/InstanceId column order with synthetic CLI output.
    for (const cli of ['aws', 'az', 'gcloud', 'auth']) {
      const body = cli === 'aws' ? 'printf "%s\\n" "$ROW"' : cli === 'auth' ? 'echo GCP_AUTH_MODE=legacy' : 'exit 0';
      writeFileSync(join(dir, cli), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    }
    const stdout = execFileSync('zsh', ['scripts/res/res-actuator.sh', 'roster', '-'], {
      encoding: 'utf8', env: { HOME: dir, ELANOUS_CLOUD_CLI_DIR: dir, ELANOUS_GCP_KEYLESS_ENV: join(dir, 'auth'),
        ROW: ['elanous-' + worker.host, 'running', worker.type, worker.instanceId, 'None'].join('\t') },
    });
    const roster: RosterDeps = {
      policy, root: w.root, seatState: w.deps().seatState, now: w.now, live: true,
      leases: () => [], incident: null, shadow() { throw Error('unexpected shadow'); },
      actuate: step => ({ status: 0, stderr: '', stdout: step === 'roster' ? stdout : '' }),
    };
    const samplesPerHour = 60 / policy.sampleMin;
    for (let sample = 0; sample < samplesPerHour; sample++) {
      roster.now = w.now;
      expect(rosterCollect(roster).outcome).toBe('ok');
      w.tick(policy.sampleMin);
    }
    expect(rosterReport(roster).line).toContain('1.0h $' + quote.toFixed(1));
    const samples = readFileSync(join(w.root, 'vm-roster/samples.jsonl'), 'utf8');
    expect(monthSpendUsd(samples, policy.sampleMin, w.now)).toBeCloseTo(quote);
    await nodeFacts(w.deps());
    const facts = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8'));
    expect(facts.monthSpendUsd + facts.spotMonthUsd).toBeCloseTo(quote);
  } finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
});
