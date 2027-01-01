// GOAL-RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK-PROOF — 12-18: the HQ Developer ID identity was there, yet background codesign (SSH ·
// agents · the release graph) failed errSecInternalComponent — the login keychain is GUI-only (partition list prompt). Prescription:
// a release-only signing keychain whose password is an eln secret, unlocked ⊕ set-key-partition-list by the publish node right
// before signing, on every run (reboot-proof), and proven usable before the build.
// Real code: scripts/release-loop/desktop-build-node.ts runDesktopBuild ⊕ desktop-mac-sign.ts. Fakes: the build host (git · bun ·
// electron-builder output) and a keychain world where codesign --sign works only from a keychain this boot unlocked with a
// partition list naming codesign: (anything else = errSecInternalComponent, as on the HQ host). No shadow path.
//   K1 background build · release-only keychain → unlock (stdin) ⊕ partition list ⊕ probe signature ⊕ signed receipt
//   K2 reboot (keychain relocked) → the next run unlocks again and signs (no manual step)
//   K3 the secret names the login keychain → refused before any unlock or build, names only
//   K4 the key is not usable after unlock (errSecInternalComponent) → refused at the probe, before the 10-minute build
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { readGraphContext, type CommandResult, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { FAKE_KEYCHAIN_PASSWORD, fakeMacSigning, type FakeMacSigning } from '../release/mac-sign-fake.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const RELEASE_KEYCHAIN = '/scene/keychains/signing.keychain-db';
const LOGIN_KEYCHAIN = '/Users/scene/Library/Keychains/login.keychain-db';
const INTERNAL: CommandResult = { status: 1, stdout: '', stderr: 'scene-probe: errSecInternalComponent\n' };

/** The build host's keychains: unlocked + partition-listed this boot · reboot relocks everything. */
function keychainWorld() {
  const ready = new Set<string>();
  let scripts = '';
  return {
    reboot() { ready.clear(); scripts = ''; },
    /** security -i: an unlock with set-key-partition-list …codesign: for the same keychain makes it usable this boot */
    unlock(script: string): void {
      if (!script.includes(`"${FAKE_KEYCHAIN_PASSWORD}"`)) return;
      scripts += script;
      const kc = /unlock-keychain -p "(?:[^"\\]|\\.)*" "([^"]+)"/u.exec(script)?.[1];
      const unlocked = kc ?? /unlock-keychain -p "(?:[^"\\]|\\.)*" "([^"]+)"/u.exec(scripts)?.[1];
      if (unlocked && new RegExp(`set-key-partition-list -S [^\\n]*codesign:[^\\n]* "${unlocked.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}"`, 'u').test(scripts)) ready.add(unlocked);
    },
    sign(args: string[]): CommandResult | null {
      if (!args.includes('--sign')) return null;
      const kc = args[args.indexOf('--keychain') + 1];
      return kc && ready.has(kc) ? { status: 0, stdout: '', stderr: '' } : INTERNAL;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK-PROOF',
  title: 'Background release signing unlocks a release-only keychain each run (reboot-proof) · login keychain and unusable keys refused before the build',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const version = `0.4.${20 + ctx.seed}`;
    const commit = 'c'.repeat(40);
    const prepared = join(ctx.universeRoot, 'prepared');
    const distDir = join(prepared, policy.cli_dir);
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'candidate CLI');
    writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir, publicRepo: 'example/elanous' }));
    const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as { graph_id: string; nodes: Array<{ node_id: string; recipe?: string }> };
    const contextPath = join(ctx.universeRoot, 'release-context.json');
    writeFileSync(contextPath, JSON.stringify({ graphId: graph.graph_id, nodeId: graph.nodes.find(n => n.recipe === 'cmd:desktop-build')!.node_id, input: { version, previousVersion: '0.4.19' },
      outputs: { prepare: { outcome: 'ok', out: prepared, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } } }));
    const context = () => readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, ELANOUS_CONFIG_DIR: ctx.universeRoot });
    const world = keychainWorld();

    const attempt = async (fake: FakeMacSigning, o: { usable?: boolean } = {}) => {
      const builds: string[][] = []; const probes: string[][] = [];
      const macSignatures: Array<{ keychain: string | null; status: number | null }> = [];
      const run: CommandRunner = (program, args, cwd) => {
        if (program === 'security' && args[0] === 'find-identity') return fake.handle(program, args)!;
        if (program === 'codesign' && args.includes('--sign')) { probes.push(args); return o.usable === false ? INTERNAL : world.sign(args)!; }
        const signed = fake.handle(program, args);
        if (signed) return signed;
        const ok = { status: 0, stdout: '', stderr: '' };
        if (program === 'git') { if (args[0] === 'clone') mkdirSync(args.at(-1)!, { recursive: true }); return ok; }
        if (program === 'bun') return ok;
        if (program === 'env') {
          if (args.includes('install')) return ok;
          builds.push(args);
          const dir = join(cwd!, policy.builder_output);
          mkdirSync(dir, { recursive: true });
          if (args.includes('dist:mac')) {
            const keychain = args.find(a => a.startsWith('CSC_KEYCHAIN='))?.slice('CSC_KEYCHAIN='.length) ?? null;
            const signature = world.sign(['--sign', 'Developer ID', '--keychain', keychain ?? ''])!;
            macSignatures.push({ keychain, status: signature.status });
            if (signature.status !== 0) return signature;
            fake.makeApp(dir); for (const ext of ['dmg', 'zip', 'zip.blockmap']) writeFileSync(join(dir, `Elanous-${version}-arm64.${ext}`), `fixture ${ext}`);
          }
          else writeFileSync(join(dir, `Elanous-${version}-windows-x64-setup.exe`), 'fixture exe');
          return ok;
        }
        throw new Error(`unexpected synthetic command ${program} ${args.join(' ')}`);
      };
      const runInput: typeof fake.runInput = (command, args, input, t) => { const r = fake.runInput(command, args, input, t); if (r.status === 0) world.unlock(input); return r; };
      let error = ''; let signed = false;
      try { const r = await runDesktopBuild(context(), run, { runInput }); signed = r.macSign.ok === true; rmSync(join(r.assetsDir, '..'), { recursive: true, force: true }); } catch (e) { error = String(e); }
      return { error, signed, builtMac: builds.some(a => a.includes('dist:mac')), probes, unlocks: fake.unlocks.filter(s => s.startsWith('unlock-keychain ')).length, partitions: fake.unlocks.filter(s => s.startsWith('set-key-partition-list ')).length, macSignatures };
    };
    const fail = (name: string, detail: unknown) => simWorldFailure(name, JSON.stringify(detail));
    const leak = (x: { error: string }) => x.error.includes(FAKE_KEYCHAIN_PASSWORD) || x.error.includes(RELEASE_KEYCHAIN) || x.error.includes(LOGIN_KEYCHAIN);

    // K1 — background build from the release-only keychain
    const k1 = await attempt(fakeMacSigning(policy.mac_sign));
    ctx.recorder.event('release.signing-keychain', { case: 'K1 background', ...k1 });
    if (k1.macSignatures.length !== 1 || k1.macSignatures[0]?.keychain !== RELEASE_KEYCHAIN || k1.macSignatures[0]?.status !== 0) return fail('K1 dist:mac expected a signature from the unlocked release CSC_KEYCHAIN', { expected: { keychain: RELEASE_KEYCHAIN, status: 0 }, observed: k1.macSignatures });
    if (!k1.signed || k1.unlocks !== 1 || k1.probes.length !== 1 || !k1.probes[0]!.includes(RELEASE_KEYCHAIN)) return fail('K1 background build signs from the unlocked release keychain', k1);
    if (k1.partitions !== 1) return fail('K1 expected one partition-list application', { expected: 1, observed: k1.partitions });
    // K2 — reboot relocks the keychain; the next run unlocks it again by itself
    world.reboot();
    const k2 = await attempt(fakeMacSigning(policy.mac_sign));
    ctx.recorder.event('release.signing-keychain', { case: 'K2 after reboot', ...k2 });
    if (!k2.signed || k2.unlocks !== 1) return fail('K2 after a reboot the node unlocks again and signs', k2);
    if (k2.partitions !== 1 || k2.macSignatures.length !== 1 || k2.macSignatures[0]?.keychain !== RELEASE_KEYCHAIN || k2.macSignatures[0]?.status !== 0) return fail('K2 expected dist:mac to sign from the unlocked release keychain after reboot', { expected: { keychain: RELEASE_KEYCHAIN, status: 0, partitions: 1 }, observed: { signatures: k2.macSignatures, partitions: k2.partitions } });
    // K3 — the login keychain (GUI-only) is refused before unlock or build, names only
    const k3 = await attempt(fakeMacSigning(policy.mac_sign, { keychainPath: LOGIN_KEYCHAIN }));
    ctx.recorder.event('release.signing-keychain', { case: 'K3 login keychain', refused: k3.error !== '', builtMac: k3.builtMac, unlocks: k3.unlocks });
    if (!/login keychain/u.test(k3.error) || !k3.error.includes(policy.mac_sign.keychain_secret) || k3.unlocks !== 0 || k3.builtMac || leak(k3)) return fail('K3 login keychain refused before unlock and build', { ...k3, error: k3.error.slice(0, 300) });
    // K4 — unlocked but the key is not usable → refused at the probe, before the build
    world.reboot();
    const k4 = await attempt(fakeMacSigning(policy.mac_sign), { usable: false });
    ctx.recorder.event('release.signing-keychain', { case: 'K4 key unusable', refused: k4.error !== '', builtMac: k4.builtMac });
    if (!/probe failed \(errSecInternalComponent\)/u.test(k4.error) || k4.builtMac || leak(k4)) return fail('K4 unusable key refused at the probe before the build', { ...k4, error: k4.error.slice(0, 300) });
    return { ok: true };
  },
}];
