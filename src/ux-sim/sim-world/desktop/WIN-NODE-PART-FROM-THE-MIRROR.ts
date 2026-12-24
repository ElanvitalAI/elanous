import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { canonicalJson, kidOf, repairPolicy } from '../../../../apps/desktop/src/doctor-remedy.js';
import { installWinNativeNode, loadWinNativeNodePolicy } from '../../../platform/win-node-install.js';
import { packageVersion } from '../../../version/code-revision.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'WIN-NODE-PART-FROM-THE-MIRROR';
type Case = 'good' | 'old' | 'hash' | 'signature' | 'blocked' | 'not-listed' | 'unknown' | 'pin';

function runCase(kind: Case) {
  const root = mkdtempSync(join(tmpdir(), 'node-mirror-scene-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const kid = kidOf(spki);
    const bytes = Buffer.from('test node archive, not a real Node distribution');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const nodePolicy = { ...loadWinNativeNodePolicy(), sha256: { x64: kind === 'pin' ? '0'.repeat(64) : hash } };
    const version = kind === 'old' ? '0.4.17' : '0.4.27';
    const appRoot = join(root, 'app'); mkdirSync(appRoot);
    if (kind !== 'unknown') writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ version }));
    const part = { id: 'node', kind: 'node-runtime', symptom: 'NODE_RUNTIME_MISSING', name: 'node-test.zip', sha256: hash,
      size: bytes.length, min_app_version: '0.4.18', match: { version: nodePolicy.version, arch: 'x64' } };
    const unsigned = { v: 1, kid, sequence: 1, published_at: '2026-12-24T00:00:00Z', parts: kind === 'not-listed' ? [] : [part], hotfix: [] };
    const signingKey = kind === 'signature' ? generateKeyPairSync('ed25519').privateKey : privateKey;
    const manifest = JSON.stringify({ ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), signingKey).toString('base64') });
    const base = 'https://mirror.test/parts/';
    const policy = { ...repairPolicy(), mirrors: [{ id: 'test', base }], trustedKeys: [{ kid, spki }] };
    const urls: string[] = [], logs: string[] = [];
    const local = 'C:\\Users\\test\\AppData\\Local';
    const installDir = win32.join(local, nodePolicy.installRelDir);
    const physical = join(root, 'installed');
    const stage = join(root, 'stage');
    let userPath = 'C:\\Windows';
    const deps = {
      platform: 'win32' as const, arch: 'x64', env: { LOCALAPPDATA: local, USERPROFILE: 'C:\\Users\\test', PATH: 'C:\\Windows' }, locale: 'en' as const,
      // The good case injects no version: the installer must read its own running version.
      ...(kind === 'good' ? {} : { appVersion: () => packageVersion(appRoot) }), repairPolicy: policy, repairStore: join(root, 'parts'), onRepairLine: (line: string) => logs.push(line),
      mkdtemp: () => { mkdirSync(stage); return stage; }, removeTree: () => {},
      exists: (p: string) => {
        if (p.toLowerCase() === installDir.toLowerCase()) return existsSync(physical);
        const relative = p.toLowerCase().startsWith(installDir.toLowerCase() + '\\') ? p.slice(installDir.length + 1) : '';
        return !!relative && existsSync(join(physical, relative));
      },
      extractZip: (zip: string) => {
        if (!readFileSync(zip).equals(bytes)) return { ok: false, error: 'wrong archive' };
        const extracted = join(root, 'extracted'); mkdirSync(extracted);
        for (const name of ['node.exe', 'npm.cmd', 'npx.cmd']) writeFileSync(join(extracted, name), `installed ${name}`);
        return { ok: true };
      },
      installExtractedDir: () => { renameSync(join(root, 'extracted'), physical); return { ok: true }; },
      getUserPath: () => userPath, setUserPath: (p: string) => { userPath = p; return true; }, broadcastEnvChange: () => true,
      run: (cmd: string, args: readonly string[], env?: Readonly<Record<string, string | undefined>>) => {
        if (/powershell/i.test(cmd) && args.join(' ').includes("GetEnvironmentVariable('Path','Machine')")) return { code: 0, stdout: `C:\\Windows;${userPath}` };
        if (cmd === 'where' && existsSync(join(physical, 'node.exe')) && (env?.PATH ?? '').toLowerCase().includes(installDir.toLowerCase())) return { code: 0, stdout: win32.join(installDir, 'node.exe') };
        if (cmd === 'curl.exe') {
          const url = args[args.length - 1]!; urls.push(url);
          if (url.startsWith(base) && kind !== 'blocked') {
            const out = args[args.indexOf('-o') + 1]!;
            if (url === base + policy.manifestName) { writeFileSync(out, manifest); return { code: 0, stdout: '' }; }
            if (url.includes(hash)) { const body = Buffer.from(bytes); if (kind === 'hash') body[0] ^= 1; writeFileSync(out, body); return { code: 0, stdout: '' }; }
          }
          return { code: 1, stdout: '', stderr: 'network blocked' };
        }
        if (cmd.toLowerCase().endsWith('node.exe') && existsSync(join(physical, 'node.exe'))) return { code: 0, stdout: nodePolicy.version };
        if (cmd === 'cmd' && args.some(a => /npx\.cmd|npm\.cmd/i.test(a)) && existsSync(physical)) return { code: 0, stdout: '11.0.0' };
        return { code: 1, stdout: '' };
      },
    };
    const result = installWinNativeNode(deps, nodePolicy);
    return { result, urls, logs, installed: existsSync(join(physical, 'node.exe')),
      node: existsSync(join(physical, 'node.exe')) ? readFileSync(join(physical, 'node.exe'), 'utf8') : null };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'The Windows installer takes the Node part from the update server',
  async run(ctx) {
    const problems: string[] = [];
    const check = (part: string, ok: boolean, expected: string, observed: unknown) => {
      if (!ok) problems.push(`${part}: expected ${expected}, observed ${JSON.stringify(observed)}`);
    };
    for (const kind of ['good', 'old', 'hash', 'signature', 'blocked', 'not-listed', 'unknown', 'pin'] as const) {
      try {
        const o = runCase(kind);
        if (kind === 'good') {
          const mirrorPart = o.urls.some(u => u.startsWith('https://mirror.test/parts/') && u.includes('node-test.zip'));
          const officialZips = o.urls.filter(u => u.startsWith('https://nodejs.org/') && u.endsWith('.zip')).length;
          const observed = { status: o.result.status, installed: o.installed, node: o.node, mirrorPart, officialZips };
          check('C1', o.result.ok && o.result.status === 'installed' && o.installed && o.node === 'installed node.exe' && mirrorPart && officialZips === 0, "the running app's own version installs Node from the signed mirror with zero nodejs.org zip requests", observed);
          check('U1', o.result.ok && o.installed && mirrorPart && officialZips === 0, 'shipped installer installs the signed mirror part with nodejs.org blocked and zero nodejs.org zip requests', observed);
        } else {
          const code = { old: 'app too old', hash: 'REPAIR_PART_HASH_MISMATCH', signature: 'REPAIR_MANIFEST_UNTRUSTED', blocked: 'REPAIR_MANIFEST_UNREACHABLE', 'not-listed': 'REPAIR_PART_NOT_LISTED', unknown: 'app version unreadable', pin: 'does not match the pinned hash' }[kind];
          check(`E1-${kind}`, !o.installed && !o.result.ok && o.logs.some(l => l.includes(code)), `no installation and log containing ${code}`, { status: o.result.status, installed: o.installed, logs: o.logs });
          if (kind === 'blocked') check('E1-blocked-message', o.result.reason === 'shasums-failed' && o.result.nextAction === 'Download failed — check network/proxy settings and retry `elanous doctor --fix --yes`.', 'today’s network/proxy retry message', o.result);
        }
      } catch (error) {
        const parts = kind === 'good' ? ['C1', 'U1'] : [`E1-${kind}`];
        for (const part of parts) problems.push(`${part}: expected completed ${kind} case, observed ${String(error)}`);
      }
    }
    if (problems.length) return { ok: false, diff: problems.join('\u2028') };
    ctx.recorder.event('win.node.signed.mirror');
    return { ok: true };
  },
}];
