// The shipped dry-run is not write-free; its isolated-home inventory is a registered red.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drFailoverDoorMain, type DoorPorts } from '../../../hq/dr-failover-door.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { nodePlace, nodeHarvest, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function inventory(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  function visit(path: string, rel: string): void {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(join(path, entry.name), name);
      else if (entry.isFile()) files[name] = readFileSync(join(path, entry.name)).toString('base64');
      else throw new Error(`unexpected non-file in isolated home: ${name}`);
    }
  }
  visit(root, '');
  return files;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-4',
  title: 'Real worker envelopes, standalone review and write-free DR dry run',
  async run(ctx) {
    // A fresh Bun process executes the registered projection scene, not the test runner.
    const standalone = spawnElanousSync(['sim', 'run', 'supervisors/REVIEW-PROJECTION-SECURITY-FIELD', '--seeds', '1'],
      { cwd: join(import.meta.dir, '../../../..'), stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 90000,
        env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot } });
    ctx.recorder.event('standalone-review-projection', { status: standalone.status, stdout: standalone.stdout.toString(), stderr: standalone.stderr.toString() });
    if (standalone.status !== 0 || !standalone.stderr.toString().includes('legacy=pass graph=pass')) {
      return simWorldFailure(JSON.stringify({ status: standalone.status, stdout: standalone.stdout, stderr: standalone.stderr }), 'standalone review projection failed');
    }
    let device!: CapsuleDevice;
    await capsule(ctx.universeRoot, 'implement', 'bash', '', { hqSeenScene: true, ready: d => { device = d; } });
    let batch = '';
    const rigged = rig(join(ctx.universeRoot, 'conductor', ctx.engine), 'CHAIN-CELL', () => false, { readBatch: () => batch });
    rigged.hosts = [device.host];
    const deps = rigged.d(new Date('2026-12-16T00:00:00Z'));
    const ledger = readLedger(deps);
    ledger.goals['CHAIN-CELL']!.contract = simCellContract('CHAIN-CELL');
    ledger.goals['CHAIN-CELL']!.goal = `Improve the existing README.md fixture. The test must pass.\n\n${contractDocumentBlock(simCellContract('CHAIN-CELL'))}`;
    writeFileSync(join(deps.dir, 'ledger.json'), JSON.stringify(ledger));
    nodePlace(deps);
    if (rigged.launches.length !== 1) return simWorldFailure(JSON.stringify(readLedger(deps)), 'conductor did not place the synthetic goal');
    const goal = rigged.launches[0]!.goals[0]!;
    const remote = liveBatchRemote(device.origin, 60000, device.seams, { repo: device.hq, runId: 'core-findings-other-4' });
    const answer = await remote.run(device.host, { id: goal.id, goal: goal.goal }, new AbortController().signal);
    if (answer.state !== 'finished') return simWorldFailure(JSON.stringify(answer), 'worker batch did not finish');
    const envelope = answer.envelope;
    batch = JSON.stringify({ envelopes: [envelope] });
    nodeHarvest(deps);
    const row = readLedger(deps).goals['CHAIN-CELL'];
    ctx.recorder.event('worker-batch-and-conductor-ledger', { envelope, row });
    if (envelope.state !== 'done' || envelope.stage !== 'S10' || envelope.reason !== 'ok' || row?.stage !== 'S10' || row?.reason !== 'ok') {
      return simWorldFailure(JSON.stringify({ envelope, row }), 'worker envelope and conductor ledger disagree with the expected outcome');
    }
    const home = join(ctx.universeRoot, 'door-home');
    const cfg = join(home, 'cfg');
    mkdirSync(join(home, '.elanous-hq'), { recursive: true });
    mkdirSync(cfg, { recursive: true });
    const now = Date.parse('2026-12-16T05:40:00+09:00') / 1000;
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
    writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: now - 3600 }));
    const sent: string[] = [];
    const ports: DoorPorts = {
      home, env: {}, now: () => now, readText: path => readFileSync(path, 'utf8'),
      send: async text => { sent.push(text); return { sent: true }; },
      run: (cmd, args) => {
        if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
        if (cmd === 'tailscale' && args[0] === 'ping') return { status: 1, stdout: '', stderr: 'timed out' };
        if (cmd === 'curl') return { status: 28, stdout: '000', stderr: '' };
        if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
        return { status: 1, stdout: '', stderr: 'unexpected command' };
      },
    };
    const before = inventory(home);
    const output: string[] = [];
    const rc = await drFailoverDoorMain(['start', '--dry-run', '--config-dir', cfg], ports, line => output.push(line));
    const after = inventory(home);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => before[name] !== after[name]);
    ctx.recorder.event('dry-run-inventory', { rc, changed, sent: sent.length });
    if (changed.length) return simWorldFailure(JSON.stringify({ changed, rc, output }), 'dry-run changes isolated home');
    if (rc !== 0 || !output.some(line => line.includes('dry-run: the door is OPEN'))) {
      return simWorldFailure(JSON.stringify({ rc, output }), 'dry-run did not reach the open door');
    }
    return { ok: true };
  },
}];
