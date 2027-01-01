import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { runOfficeRollout, rolloutPolicy, type RolloutPorts } from '../../../platform/office-rollout.js';
import type { SimWorldScenario } from '../types.js';

/** Scene storage must sit outside any checkout (the rollout refuses a `.git` above it), so skip a temp base that has one. */
function outsideGitTmp(): string {
  for (const base of [tmpdir(), '/var/tmp', homedir()]) {
    let inGit = false;
    for (let d = realpathSync(base); ; d = dirname(d)) {
      if (existsSync(join(d, '.git'))) { inGit = true; break; }
      if (dirname(d) === d) break;
    }
    if (!inGit) return base;
  }
  return tmpdir();
}

export function rolloutFixture(count: number) {
  const root = mkdtempSync(join(outsideGitTmp(), 'office-rollout-scene-'));
  const dir = join(root, 'office-rollout');
  mkdirSync(dir);
  const targets = Array.from({ length: count }, (_, i) => ({ id: `synthetic-${i}`, host: `synthetic-${i}.invalid` }));
  const plan = { version: '1.2.3', publisher: 'Synthetic publisher', configurationName: 'SyntheticEndpoint', targets };
  writeFileSync(join(dir, 'targets.json'), JSON.stringify(plan));
  const artifact: RolloutPorts['artifact'] = async version => ({ url: 'https://feed.invalid/setup.exe', sha512: 'synthetic', version });
  return { root, dir, targets, plan, artifact };
}

export const cases = ['mixed', 'screen-mismatch', 'concurrent', 'empty-targets', 'rerun-preserves-receipt', 'save-failure-drains-workers', 'shipped-ports'] as const;
export async function exerciseOfficeRollout(mode: typeof cases[number]) {
  const { root, dir, targets, plan, artifact } = rolloutFixture(mode === 'empty-targets' ? 0 : mode === 'save-failure-drains-workers' ? 2 : 4);
  let active = 0, peak = 0, healed = false;
  const calls: string[] = [];
  const ports: RolloutPorts = {
    artifact,
    install: async target => {
      calls.push(target.id); active++; peak = Math.max(peak, active);
      await Promise.resolve(); active--;
      if (mode === 'mixed' && target.id === targets[2]!.id && !healed) return { status: 'failed', reason: 'offline' };
      if (mode === 'mixed' && target.id === targets[3]!.id) return { status: 'needs-human', reason: 'uac-required' };
      return { status: 'installed', reason: 'installed' };
    },
    screen: async target => ({ opened: mode !== 'screen-mismatch' || target.id !== targets[0]!.id, version: mode === 'screen-mismatch' ? '0.0.1' : plan.version }),
  };
  try {
    if (mode === 'shipped-ports') {
      // No ports given: the shipped feed read and the shipped install run. Only the network and PowerShell itself are stand-ins.
      const sha512 = 'A'.repeat(86) + '==', asked: string[] = [], shell = join(root, 'powershell'), network = globalThis.fetch;
      writeFileSync(shell, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${root}/argv'\ncat > '${root}/stdin.'$$\necho '{"status":"installed","reason":"installed"}'\n`, { mode: 0o700 });
      globalThis.fetch = (async (url: URL | string) => {
        asked.push(String(url));
        return new Response(`version: ${plan.version}\nfiles:\n  - url: setup.exe\n    sha512: ${sha512}\n`);
      }) as unknown as typeof fetch;
      let receipt;
      try { receipt = await runOfficeRollout({ root, system: { platform: 'win32', shell: () => shell } }); }
      finally { globalThis.fetch = network; }
      // an installer that ended says nothing about the first screen: a person still looks
      assert.deepEqual(receipt.rows.map(r => `${r.status} ${r.reason}`), targets.map(() => 'needs-human skydive-check-required'));
      assert.equal(asked.length, 1);
      const argv = readFileSync(join(root, 'argv'), 'utf8').trim().split('\n');
      assert.equal(argv.length, targets.length);
      for (const line of argv) {
        assert.ok(existsSync(line.split(' -File ')[1]!), `the shipped script is not at ${line}`);
        assert.ok(!line.includes('synthetic-') && !line.includes(plan.publisher), 'a target or the publisher is in the arguments');
      }
      const sent = readdirSync(root).filter(f => f.startsWith('stdin.')).map(f => JSON.parse(readFileSync(join(root, f), 'utf8')));
      assert.deepEqual(sent.map(s => s.target.id).sort(), targets.map(t => t.id).sort());
      const from = new URL('setup.exe', asked[0]!).href;
      assert.ok(sent.every(s => s.artifact.sha512 === sha512 && s.artifact.url === from && s.publisher === plan.publisher));
      return;
    }
    if (mode === 'empty-targets') {
      await assert.rejects(runOfficeRollout({ root, ports }), /Invalid rollout input/);
      assert.equal(calls.length, 0);
      assert.equal(existsSync(join(dir, 'active')), false);
      return;
    }
    if (mode === 'concurrent') {
      let release!: () => void, entered!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const ready = new Promise<void>(r => { entered = r; });
      const artifact = ports.artifact;
      ports.artifact = async version => { entered(); await gate; return artifact(version); };
      const first = runOfficeRollout({ root, ports });
      await ready;
      try { await assert.rejects(runOfficeRollout({ root, ports }), /Rollout active/); }
      finally { release(); await first; }
      assert.equal(calls.length, targets.length);
      return;
    }
    if (mode === 'rerun-preserves-receipt') {
      await runOfficeRollout({ root, ports });
      const savedBefore = readFileSync(join(dir, 'receipt.json'), 'utf8');
      calls.length = 0;
      await assert.rejects(runOfficeRollout({ root, ports }), /Existing rollout receipt found/);
      assert.equal(readFileSync(join(dir, 'receipt.json'), 'utf8'), savedBefore);
      assert.equal(calls.length, 0);
      assert.equal(existsSync(join(dir, 'active')), false);
      return;
    }
    if (mode === 'save-failure-drains-workers') {
      let releasePeer!: () => void, peerEntered!: () => void;
      const peerGate = new Promise<void>(r => { releasePeer = r; });
      const peerReady = new Promise<void>(r => { peerEntered = r; });
      const failPorts: RolloutPorts = {
        artifact,
        install: async target => {
          calls.push(target.id);
          if (target.id === targets[0]!.id) {
            await peerReady;
            mkdirSync(join(dir, 'receipt.json.tmp'), { recursive: true });
            return { status: 'installed', reason: 'installed' };
          }
          peerEntered();
          await peerGate;
          return { status: 'installed', reason: 'installed' };
        },
        screen: async () => ({ opened: true, version: plan.version }),
      };
      const first = runOfficeRollout({ root, ports: failPorts });
      await peerReady;
      await new Promise(r => setTimeout(r, 20));
      try {
        await assert.rejects(runOfficeRollout({ root, ports }), /Rollout active/);
      } finally {
        releasePeer();
        await assert.rejects(first);
      }
      assert.equal(existsSync(join(dir, 'active')), false);
      assert.deepEqual(calls.sort(), targets.map(t => t.id).sort());
      return;
    }
    const receipt = await runOfficeRollout({ root, ports });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), receipt);
    assert.ok(peak <= rolloutPolicy().throttleLimit);
    if (mode === 'mixed') {
      assert.deepEqual(receipt.rows.map(r => r.status), ['verified', 'verified', 'failed', 'needs-human']);
      assert.equal(receipt.rows[2]!.reason, 'offline');
      assert.equal(receipt.rows[3]!.reason, 'uac-required');
      healed = true; calls.length = 0;
      const retry = await runOfficeRollout({ root, ports, retry: true });
      assert.deepEqual(calls.sort(), targets.slice(2).map(t => t.id).sort());
      assert.equal(retry.rows[2]!.status, 'verified');
      assert.equal(retry.rows[3]!.status, 'needs-human');
    } else {
      assert.ok(receipt.rows.every(r => r.status === 'failed' && r.reason === 'first-screen-mismatch'));
      assert.ok(receipt.rows.every(r => r.version === '0.0.1'));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const simWorldScenarios: SimWorldScenario[] = cases.map(mode => ({
  id: `OFFICE-ROLLOUT-${mode.toUpperCase()}`,
  title: `Office rollout real entry: ${mode}`,
  async run({ recorder }) {
    await exerciseOfficeRollout(mode);
    recorder.event('office.rollout.proof', { mode, synthetic: true });
    return { ok: true };
  },
}));
