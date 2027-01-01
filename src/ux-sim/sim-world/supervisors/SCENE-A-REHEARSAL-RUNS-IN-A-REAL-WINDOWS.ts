// Simulated Parallels transport: guest commands go to the shipped CLI, never a canned CLI response.
import assert from 'node:assert/strict';
import { spawn, type SpawnSyncReturns } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceLane } from '../../../cli/browser-device-lane.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

// Accept only the PowerShell control-flow subset we can actually execute. Unknown syntax fails closed.
export function guestCommands(script: string): string[][] {
  const match = /^\$ErrorActionPreference='Stop';\s*\$p = (elanous [^;]+);\s*if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \};\s*\$m = (elanous [^;]+);\s*if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \};\s*Write-Output \(\$p \+ '::SCENE_A::' \+ \$m\)$/.exec(script);
  if (!match) throw Error('Unsupported guest PowerShell');
  return [match[1]!, match[2]!].map(command => {
    const words = command.split(/\s+/);
    if (words.some(w => !/^[\w./:=+-]+$/.test(w))) throw Error('Unsupported guest argument');
    return words.slice(1);
  });
}

export async function runWindowsRehearsal(ctx: Parameters<SimWorldScenario['run']>[0], mode: 'success' | 'timeout' | 'old' = 'success') {
    const root = join(ctx.universeRoot, 'scene-a-real-windows');
    mkdirSync(join(root, '.elanous', 'desktop'), { recursive: true });
    const state = { ok: true, packaged: true, version: '1.0.0', platform: 'win32', arch: 'arm64', launch: crypto.randomUUID(), device: 'a'.repeat(64) };
    // A separate synthetic desktop process allows the synchronous prl transport to call the real CLI.
    const server = spawn(process.execPath, ['-e', `const http=require('node:http'); const s=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(process.env.SIM_STATE)});s.listen(0,'127.0.0.1',()=>console.log(s.address().port));`],
      { env: { ...process.env, SIM_STATE: JSON.stringify(state) }, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise<number>((resolvePort, reject) => {
        const timer = setTimeout(() => reject(Error('Synthetic desktop did not start')), 10000);
        server.once('error', reject);
        server.stdout.once('data', chunk => { clearTimeout(timer); resolvePort(Number(String(chunk).trim())); });
        server.once('exit', () => reject(Error('Synthetic desktop exited')));
      });
      writeFileSync(join(root, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port, token: 'sim-token' }));
      const observationPath = join(root, 'scene-a-observations.json');
      writeFileSync(observationPath, JSON.stringify({ launch: state.launch, observedAt: Date.now(), completed: true, canaries: 0, seconds: 17, taps: 0, handleVerified: true }));
      const ledgerPath = resourceLedgerPath(root), policy = runnerPolicy().prl, host = `sim-carrier-${ctx.seed}`;
      assert.equal(writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'isolated simulated carrier', kind: 'host', addTags: ['experiment:allowed', 'arch:arm64', `${policy.vm_tag}:guest-vm`, `${policy.snapshot_tag}:clean`] }, { ledgerPath }).result, 'applied');
      const trace: string[] = [], observations: { argv: string[]; stdout: string; stderr: string; status: number | null }[] = [];
      let vmState = 'suspended';
      const run: PrlRun = (args, timeout) => {
        const verb = args[0], body = args.at(-1)!;
        if (verb === 'list' && args.includes('-a') && args.includes('-j')) return { status: 0, stdout: JSON.stringify([{ status: vmState }]) };
        if (verb === 'list' && args.includes('-i') && args.includes('-j')) return { status: 0, stdout: JSON.stringify([{ Hardware: { memory: { size: '16384Mb' }, cpu: { cpus: 6 } } }]) };
        if (verb === 'list') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (verb === 'snapshot-list') return { status: 0, stdout: '{"{base}":{"name":"clean"}}' };
        if (verb === 'status') return { status: 0, stdout: `VM guest-vm exist ${vmState}\n` };
        if (verb === 'snapshot-switch') { trace.push('snapshot'); vmState = 'suspended'; }
        if (verb === 'resume') { trace.push('resume'); vmState = 'running'; }
        if (verb === 'suspend') vmState = 'suspended';
        if (verb === 'exec') {
          assert.equal(vmState, 'running');
          if (body === 'exit 0') return { status: 0, stdout: '' };
          if (body.includes('Test-Path')) return { status: 0, stdout: 'isolated' };
          trace.push('guest');
          const commands = guestCommands(body), outputs: string[] = [];
          for (const argv of commands) {
            if (mode === 'old' && argv[1] === 'scene-a') {
              observations.push({ argv, stdout: '', stderr: "error: unknown command 'scene-a'", status: 1 });
              return { status: 1, stdout: '', stderr: "error: unknown command 'scene-a'" };
            }
            const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, USERPROFILE: root, ELANOUS_SCENE_A_OBSERVATIONS: observationPath };
            delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
            const child = spawnElanousSync(['--test', ...argv], { stateDir: root, env, encoding: 'utf8', timeout: mode === 'timeout' ? 1 : timeout }) as SpawnSyncReturns<string>;
            observations.push({ argv, stdout: child.stdout ?? '', stderr: child.stderr ?? '', status: child.status });
            if (child.error || child.status !== 0) return { status: child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? '', timedOut: (child.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' };
            outputs.push(child.stdout.trim());
          }
          return { status: 0, stdout: outputs.join('::SCENE_A::') };
        }
        return { status: 0, stdout: '' };
      };
      let output = '';
      const program = new Command().exitOverride();
      // Model the carrier's adaptive-memory protocol alongside the VM lock.
      const sh = (command: string) => {
        if (command.includes('ELANOUS_ADAPTIVE_ACQUIRE')) return { status: 0, stdout: 'acquired' };
        if (command.includes('ELANOUS_ADAPTIVE_RELEASE')) return { status: 0, stdout: 'released' };
        if (command.includes('ELANOUS_ADAPTIVE_WATCH_START')) return { status: 0, stdout: 'ready' };
        if (command.includes('ELANOUS_ADAPTIVE_WATCH_ACTIVATE') || command.includes('ELANOUS_ADAPTIVE_WATCH_STOP')) return { status: 0, stdout: 'ok' };
        if (command === 'memory_pressure -Q') return { status: 0, stdout: 'System-wide memory free percentage: 85%' };
        return { status: 0, stdout: 'got' };
      };
      registerDeviceLane(program, s => { output = s; }, () => {}, { ledgerPath, connect: () => ({ run, sh }) });
      const ledger = join(root, 'attempts.jsonl');
      await program.parseAsync(['device-lane', 'rehearse-parallels', ledger, '--signature-verified'], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(result.restore.ok, true);
      assert.equal(vmState, 'suspended');
      assert.deepEqual(trace, ['snapshot', 'resume', 'guest', 'snapshot']);
      if (mode === 'timeout') {
        assert.equal(result.ok, false);
        assert.equal(existsSync(ledger), false);
        assert.deepEqual(observations.map(x => x.argv), [['browser', 'device-lane', 'state', '--json']]);
        assert.equal(observations[0]!.status, null);
        return { ok: true as const };
      }
      if (mode === 'old') {
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'Windows guest does not support browser scene-a');
        assert.equal(existsSync(ledger), false);
        assert.deepEqual(observations.map(x => x.argv), [['browser', 'device-lane', 'state', '--json'], ['browser', 'scene-a', '--json']]);
        return { ok: true as const };
      }
      assert.deepEqual(observations.map(x => x.argv), [['browser', 'device-lane', 'state', '--json'], ['browser', 'scene-a', '--json']]);
      assert.deepEqual(JSON.parse(observations[0]!.stdout), state);
      assert.equal(result.ok, true, `Guest CLI failed: ${JSON.stringify(result)}; guest status ${observations[1]!.status}; stderr ${observations[1]!.stderr}`);
      const metrics = JSON.parse(observations[1]!.stdout), row = JSON.parse(readFileSync(ledger, 'utf8').trim());
      for (const key of ['packaged', 'version', 'platform', 'arch', 'launch', 'device'] as const) assert.deepEqual(row[key], state[key]);
      for (const key of ['completed', 'canaries', 'seconds', 'taps', 'handleVerified'] as const) assert.deepEqual(row[key], metrics[key]);
      assert.equal(existsSync(ledger), true);
      ctx.recorder.event('browser.scene-a.real-windows', { restore: true, commands: observations.length });
      return { ok: true as const };
    } finally { server.kill(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-A-REHEARSAL-RUNS-IN-A-REAL-WINDOWS',
  title: 'Windows guest command reaches the shipped CLI and the snapshot is restored',
  async run(ctx) {
    await runWindowsRehearsal(ctx);
    await runWindowsRehearsal({ ...ctx, universeRoot: join(ctx.universeRoot, 'old') }, 'old');
    await runWindowsRehearsal({ ...ctx, universeRoot: join(ctx.universeRoot, 'timeout') }, 'timeout');
    return { ok: true };
  },
}];
