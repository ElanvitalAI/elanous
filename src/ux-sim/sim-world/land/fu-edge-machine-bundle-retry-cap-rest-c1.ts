import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { machineDoors } from '../../../land-graph/machine-live.js';
import { policy } from '../../../land-graph/machine-bundles.js';
import { adapterJournal } from '../../../land-graph/machine-adapter-retry.js';
import { runnerPolicy, type measureWindows } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-C1',
  title: 'Windows runner fallback after adapter execution failure',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), home = join(root, 'carrier-home');
    mkdirSync(repo, { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    // ps1-encoding: not-ps1 put creates only TypeScript fixture files
    const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    git('init', '-q'); put('src/ux-sim/simkit/run.ts', 'export {}'); git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD'); const base = git('rev-parse', 'HEAD');
    put('src/platform/win-device.ts', 'export const device = true;'); put('src/platform/win-device.test.ts', 'test');
    git('add', '.'); git('commit', '-qm', 'native'); const head = git('rev-parse', 'HEAD');
    // ps1-encoding: not-ps1 fixture POSIX adapter executable
    const adapter = join(root, policy.adapter); writeFileSync(adapter, '#!/bin/sh\nexit 1\n'); chmodSync(adapter, 0o755);
    const item = { key: 'windows/201/' + head, topic: 'windows', number: 201, head, files: ['src/platform/win-device.ts'], title: 'native' };
    const p = runnerPolicy(), carrier = 'carrier-win-sim', vm = 'win11-sim', snap = 'eln-base-sim';
    const vmId = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}', snapId = '{11111111-1111-1111-1111-111111111111}';
    let state = 'suspended', calls = 0; const receipts = new Map<string, 'pass' | 'fail'>();
    const decide = (pr: { number: number; head: string }) => receipts.has(`${pr.number}/${pr.head}`) ? `receipt-${receipts.get(`${pr.number}/${pr.head}`)}` : 'missing';
    const store = { decide, inspect: decide, write: (r: { pr: number; head: string; result: 'pass' | 'fail' }) => receipts.set(`${r.pr}/${r.head}`, r.result) };
    const remote: NonNullable<Parameters<typeof measureWindows>[0]['remote']> = (cmd, argv) => {
      if (cmd === 'ssh' && argv.length === 4) { const r = spawnSync('sh', ['-c', argv[3]!], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: home } }); return { status: r.status, stdout: r.stdout ?? '' }; }
      return { status: 0, stdout: '' };
    };
    const prl: NonNullable<Parameters<typeof measureWindows>[0]['prl']> = () => args => {
      calls++; const verb = args[0];
      if (verb === 'list') return { status: 0, stdout: `ID: ${vmId}\nName: ${vm}\n` };
      if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [snapId]: { name: snap } }) };
      if (verb === 'snapshot-switch' || verb === 'resume' || verb === 'start') { state = 'running'; return { status: 0, stdout: '' }; }
      if (verb === 'suspend') { state = 'suspended'; return { status: 0, stdout: '' }; }
      if (verb === 'status') return { status: 0, stdout: `ID: ${vmId} ${state}` };
      if (verb === 'exec') { const cmd = args.at(-1) ?? ''; if (cmd === 'exit 0') return { status: 0, stdout: '' }; if (cmd.endsWith('step-1.ps1')) return { status: 0, stdout: base + '\n' }; if (cmd.endsWith('step-2.ps1')) return { status: 0, stdout: '' }; return { status: 0, stdout: JSON.stringify({ byFile: { 'src/platform/win-device.test.ts': 1 }, pass: 1, fail: 0, green: 0, red: 0 }) }; }
      return { status: 0, stdout: '' };
    };
    const input = { root, repo, store, open: () => [], now: () => Date.parse('2026-12-23T01:00:00Z'), remote, prl,
      hosts: () => [{ host: carrier, tags: [p.host_tag, 'role:' + p.host_role, `${p.prl.vm_tag}:${vm}`, `${p.prl.snapshot_tag}:${snap}`], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }] } as unknown as Parameters<typeof measureWindows>[0];
    const result = await machineDoors(input).measure('windows', [item]);
    const rows = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    ctx.recorder.event('windows-fallback', { result, calls, rows });
    if (result[item.key] !== 'pass') return { ok: false, reason: 'Windows fallback result missing', diff: JSON.stringify(result) };
    if (calls === 0 || receipts.get('201/' + head) !== 'pass') return { ok: false, reason: 'Windows runner did not execute and record a passing measurement', diff: String(calls) };
    if (!rows.some(row => row.reason === 'adapter-error' && row.attempt === 1)) return { ok: false, reason: 'adapter failure not journaled', diff: JSON.stringify(rows) };
    const capRoot = join(root, 'cap'); mkdirSync(capRoot);
    const count = join(capRoot, 'attempts');
    const capAdapter = join(capRoot, policy.adapter);
    // ps1-encoding: not-ps1 fixture POSIX adapter executable
    writeFileSync(capAdapter, `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`); chmodSync(capAdapter, 0o755);
    let clock = Date.parse('2026-12-23T01:00:00Z');
    const capDoors = machineDoors({ root: capRoot, repo, now: () => clock, hosts: input.hosts } as Parameters<typeof measureWindows>[0]);
    for (let n = 0; n < 5; n++) { await capDoors.measure('windows', [item]); clock += 300_000; }
    const attempts = readFileSync(count, 'utf8').trim().split('\n').length;
    const capRows = readFileSync(adapterJournal(capRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (attempts !== 3 || !capRows.some(row => row.reason === 'attempt-cap')) return { ok: false, reason: 'adapter retry cap regressed', diff: JSON.stringify({ attempts, capRows }) };
    return { ok: true };
  },
}];
