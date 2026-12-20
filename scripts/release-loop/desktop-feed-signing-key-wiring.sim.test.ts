// DESKTOP-FEED-SIGNING-KEY-WIRING 0.4.19 — the Windows feed stage signs the pointer only with the vault key behind
// `eln secret desktop-update-key`. Real CLI against an isolated synthetic vault · real runWindowsFeedNode.
//   key missing  → feed deferred + ONE deduplicated issuance decision (nothing is issued by the stage)
//   key present  → pointer signed inside the vault · kid is checked against the client's pinned keys
//   kid mismatch → refused, nothing signed
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnElanousSync } from '../../src/instance/spawn-elanous.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { runWindowsFeedNode } from './desktop-win-feed-stage.js';
import type { WinSignCommandRunner } from './desktop-win-sign-node.js';
import type { GraphContext } from './node-verdict.js';

const version = '0.4.19';
const commit = 'c'.repeat(40);
const publisher = 'Fixture Publisher';
const root = mkdtempSync(join(tmpdir(), 'feed-key-wiring-'));
const bin = join(import.meta.dir, '../../bin/elanous.mjs');
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const feedPolicy = loadFeedPolicy();
const ENTRY = 'desktop-update-key';

type Vault = { home: string };
const vault = (name: string): Vault => { const home = join(root, name); mkdirSync(home, { recursive: true }); return { home }; };
const cli = (v: Vault, args: string[], input?: string) => spawnElanousSync(args, {
  bin, stateDir: join(v.home, 'state'), env: { HOME: v.home }, encoding: 'utf8', input, timeout: 60_000 }); // 출처: #48051 경계 근거 — one real vault CLI call per spawn

/** `eln …` for the node: the vault commands run the REAL CLI; `secret env` yields only the publisher; decisions are recorded. */
function harness(v: Vault) {
  const calls: string[][] = [];
  const raised: string[][] = [];
  const decisionOnceRefs = new Set<string>();
  const run: WinSignCommandRunner = (command, args, _cwd, _t, input) => {
    expect(command).toBe('eln');
    calls.push(args);
    if (args[0] === 'secret' && args[1] === ENTRY) {
      const r = cli(v, args, input);
      return { status: r.status ?? 1, stdout: String(r.stdout), stderr: '' };
    }
    if (args[0] === 'secret' && args[1] === 'env') {
      if (args[3]!.includes('KEY')) throw new Error('the stage must not export feed key material');
      return { status: 0, stdout: `export ELANOUS_WINDOWS_SIGNING_PUBLISHER='${publisher}'\n`, stderr: '' };
    }
    if (args[0] === 'decisions' && args[1] === 'raise') {
      const once = args[args.indexOf('--once-ref') + 1]!;
      if (!decisionOnceRefs.has(once)) { decisionOnceRefs.add(once); raised.push(args); }
      return { status: 0, stdout: JSON.stringify({ id: 'D-1' }), stderr: '' };
    }
    throw new Error('unexpected command ' + args.join(' '));
  };
  return { run, calls, raised };
}

function fixture(name: string) {
  const dir = join(root, name);
  const prepared = join(dir, 'prepared'); const distDir = join(prepared, 'dist'); const assetsDir = join(prepared, 'assets');
  mkdirSync(distDir, { recursive: true }); mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(prepared, 'release.json'), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir, publicRepo: 'example/elanous' }));
  const exe = `Elanous-${version}-windows-x64-setup.exe`;
  writeFileSync(join(assetsDir, exe), 'signed-installer-bytes');
  const installerSha = sha('signed-installer-bytes');
  const signed = { outcome: 'ok', verdict: 'pass', signed: true, version, commit, assetsDir, assets: [{ name: exe, sha256: installerSha }],
    verification: { signature: 'valid', timestamped: true, publisherCn: publisher, sha256: installerSha }, signing: 'azure/windows-signed' };
  const context: GraphContext = { graphId: 'release-loop', nodeId: 'desktop-win-feed-stage', runId: 'r1', input: { version, previousVersion: '0.4.18', app: 'elanous' },
    outputs: { verify: { outcome: 'ok' }, prepare: { outcome: 'ok', out: prepared, commit }, 'version-release': { commit },
      [feedPolicy.windows_receipts.elanous]: signed } };
  return { context, installerSha };
}

const verifier = (installerSha: string) => ({ platform: 'win32' as const,
  run: (() => ({ status: 0, stderr: '', stdout: JSON.stringify({ signature: 'valid', timestamped: true, sha256: installerSha }) })) as WinSignCommandRunner });

async function stage(v: Vault, name: string, trusted: Array<{ kid: string; spki: string }>) {
  const h = harness(v); const fx = fixture(name);
  let result: Record<string, unknown> = {};
  const systemRoot = process.env.SystemRoot;
  process.env.SystemRoot = 'C:\\Windows';
  try {
    await runWindowsFeedNode(fx.context, { run: h.run, trustedKeys: trusted, log: () => {}, verifier: verifier(fx.installerSha),
      fetchFeed: async () => new Response('', { status: 404 }), finish: (_n, _v, r) => { result = r; return 0; } });
  } finally {
    if (systemRoot === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = systemRoot;
  }
  return { ...h, result, vaultAfter: cli(v, ['secret', ENTRY, '--lookup']) };
}

let issued: { kid: string; publicKey: string; spki: string };
let keyed: Vault;
beforeAll(() => {
  // Fixture only: stands in for the person-approved issuance. The stage under test never runs this command.
  keyed = vault('keyed');
  const receipt = JSON.parse(String(cli(keyed, ['secret', ENTRY]).stdout));
  issued = { kid: receipt.manifest.kid, publicKey: receipt.publicKey,
    spki: createPublicKey(receipt.publicKey).export({ type: 'spki', format: 'der' }).toString('base64') };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('DESKTOP-FEED-SIGNING-KEY-WIRING', () => {
  setDefaultTimeout(120_000);
  test('key missing: feed deferred · one deduplicated issuance decision · nothing issued', async () => {
    const empty = vault('empty');
    const a = await stage(empty, 'miss-a', [{ kid: issued.kid, spki: issued.spki }]);
    const b = await stage(empty, 'miss-b', [{ kid: issued.kid, spki: issued.spki }]);
    for (const r of [a, b]) {
      expect(r.result.deferred).toEqual([{ app: 'elanous', reason: 'feed-key-missing' }]);
      expect(r.result.feeds).toEqual([]);
      expect(r.result.refused).toEqual([]);
      expect(r.vaultAfter.status).toBe(3); // still no key: the stage never issues
      expect(r.calls.some(c => c[1] === ENTRY && !c.includes('--lookup') && !c.includes('--existing'))).toBe(false);
      expect(r.calls.filter(c => c[0] === 'decisions')).toHaveLength(1);
    }
    expect(a.raised[0]).toContain('windows-feed-key-issuance');
    expect(b.raised[0]).toContain('windows-feed-key-issuance'); // same once-ref across runs → the decision store dedupes
    expect(JSON.stringify(a.result)).not.toMatch(/PRIVATE KEY|BEGIN/);
  });

  test('key present and client-trusted: pointer signed by the vault key, no key material in output', async () => {
    const r = await stage(keyed, 'present', [{ kid: issued.kid, spki: issued.spki }]);
    expect(r.result.deferred).toEqual([]);
    expect(r.result.refused).toEqual([]);
    expect(r.raised).toHaveLength(0);
    const dir = (r.result.feeds as Array<{ stagedDir: string }>)[0]!.stagedDir;
    const { signature, ...unsigned } = JSON.parse(readFileSync(join(dir, 'pointer.json'), 'utf8'));
    expect(unsigned.kid).toBe(issued.kid);
    const canon = (x: unknown): string => !x || typeof x !== 'object' ? JSON.stringify(x) : Array.isArray(x) ? '[' + x.map(canon).join(',') + ']'
      : '{' + Object.keys(x as object).sort().map(k => JSON.stringify(k) + ':' + canon((x as Record<string, unknown>)[k])).join(',') + '}';
    expect(verify(null, Buffer.from(canon(unsigned)), issued.publicKey, Buffer.from(signature, 'base64'))).toBe(true);
    expect(verify(null, Buffer.from(canon({ ...unsigned, kid: 'x' })), issued.publicKey, Buffer.from(signature, 'base64'))).toBe(false);
    expect(r.calls.some(c => c[1] === ENTRY && c.includes('--sign'))).toBe(true);
    expect(r.calls.some(c => c[1] === 'env' && c.join(' ').includes('SIGNING_KEY'))).toBe(false);
    expect(JSON.stringify([r.result, r.calls])).not.toMatch(/PRIVATE KEY/);
  });

  test('client does not trust the vault kid: refused · nothing signed · no decision', async () => {
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
    const r = await stage(keyed, 'mismatch', [{ kid: sha(other), spki: other.toString('base64') }]);
    expect(r.result.refused).toEqual(['elanous']);
    expect(r.result.feeds).toEqual([]);
    expect(r.result.deferred).toEqual([]);
    expect(r.calls.some(c => c.includes('--sign'))).toBe(false);
    expect(r.raised).toHaveLength(0);
  });

  test('rotated vault with several issued keys: the client-trusted slot signs, not the first by name', async () => {
    const rotated = vault('rotated');
    const keys = [0, 1].map(() => {
      const receipt = JSON.parse(String(cli(rotated, ['secret', ENTRY]).stdout));
      return { secretId: receipt.secretId as string, kid: receipt.manifest.kid as string, publicKey: receipt.publicKey as string,
        spki: createPublicKey(receipt.publicKey).export({ type: 'spki', format: 'der' }).toString('base64') };
    }).sort((a, b) => a.secretId.localeCompare(b.secretId));
    const trustedLast = keys[1]!; // the bare lookup would pick keys[0]
    const r = await stage(rotated, 'rotated', [{ kid: trustedLast.kid, spki: trustedLast.spki }]);
    expect(r.result.refused).toEqual([]);
    expect(r.result.deferred).toEqual([]);
    const dir = (r.result.feeds as Array<{ stagedDir: string }>)[0]!.stagedDir;
    expect(JSON.parse(readFileSync(join(dir, 'pointer.json'), 'utf8')).kid).toBe(trustedLast.kid);
    expect(r.calls.some(c => c.includes('--sign') && c.includes(trustedLast.secretId))).toBe(true);
  });
});
