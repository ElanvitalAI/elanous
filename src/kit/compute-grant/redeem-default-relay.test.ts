// DESKTOP-CODE-DEFAULT-RELAY — the CLI entry point of the special code (`eln ai code <CODE>` → redeemOnDevice; `eln grant redeem`
// shares bareCodeRelay): a bare code reaches the policy relay, a link wins, no default → the link is asked for. Fake relay only
// (the network boundary) · an isolated state dir. No shadow mode.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerAiConnectCommand } from '../../cli/ai-connect-cli.js';
import type { AiConnectDeps } from '../../onboarding/ai-connect.js';
import { bareCodeRelay, redeemOnDevice, registerGrantCommands } from './cli.js';
import { loadGrantPolicy } from './policy.js';
import * as codexSetup from './codex-setup.js';

const DEFAULT = 'https://relay.default.test';
const LINKED = 'https://relay.linked.test';
const until = new Date(Date.now() + 3_600_000).toISOString();

function relay() {
  const hits: string[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    hits.push(u);
    if (JSON.parse(String(init?.body ?? '{}')).code !== 'ELN-ABCD-EFGH') return Response.json({ error: { code: 'unknown-code', message: 'This code is not valid.' } }, { status: 404 });
    if (u.endsWith('/v1/grant/preview')) return Response.json({ offer: { from: 'Sample Class', jobs: ['text-to-3d'], perSeat: '$1.00', left: '$1.00', until } });
    if (u.endsWith('/v1/grant/redeem')) return Response.json({ seat: 's1', grant: 'g1', token: 'egs_synthetic_test_seat_token', badge: { from: 'Sample Class', jobs: ['text-to-3d'], left: '$1.00', until }, benefit: { kind: 'credits', name: 'Sample Class', until } });
    return new Response('?', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch: fake, hits };
}

let dir = '';
const dirs: string[] = [];
const prior = process.env.ELANOUS_STATE_DIR;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'redeem-relay-')); dirs.push(dir); process.env.ELANOUS_STATE_DIR = dir; });
afterAll(() => { if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior; for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
// a fresh seat file per scene: a seat this device already holds for the code is reused, not redeemed again
// (GRANT-REDEEM-IDEMPOTENT-DEVICE · #45155) — so each scene starts with no seat on ELN-ABCD-EFGH
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'redeem-relay-')); dirs.push(dir); process.env.ELANOUS_STATE_DIR = dir; });

describe('eln ai code <CODE> — bare code → the policy relay', () => {
  test('bare code: preview ⊕ redeem both reach redeem.default_relay', async () => {
    const rl = relay();
    const lines: string[] = [];
    const r = await redeemOnDevice('ELN-ABCD-EFGH', { out: (l) => lines.push(l), claudeCode: false, fetch: rl.fetch, policy: { redeem: { defaultRelay: DEFAULT } } });
    expect(r.ok).toBe(true);
    expect(rl.hits).toEqual([`${DEFAULT}/v1/grant/preview`, `${DEFAULT}/v1/grant/redeem`]);
    expect(lines[0]).toStartWith('Accepted — Credit by Sample Class');
  });

  test('a pasted link wins over the default · --relay wins over the default', async () => {
    const rl = relay();
    const r = await redeemOnDevice(`${LINKED}/g/ELN-ABCD-EFGH`, { out: () => {}, claudeCode: false, fetch: rl.fetch, policy: { redeem: { defaultRelay: DEFAULT } } });
    expect(r.ok).toBe(true);
    expect(rl.hits.every((h) => h.startsWith(LINKED))).toBe(true);
    expect(bareCodeRelay(LINKED, { redeem: { defaultRelay: DEFAULT } })).toBe(LINKED);
    expect(bareCodeRelay(undefined, { redeem: { defaultRelay: DEFAULT } })).toBe(DEFAULT);
  });

  test('no default in the policy → the link is asked for · nothing called', async () => {
    const rl = relay();
    const r = await redeemOnDevice('ELN-ABCD-EFGH', { out: () => {}, claudeCode: false, fetch: rl.fetch, policy: { redeem: { defaultRelay: null } } });
    expect(!r.ok && r.message).toBe('Open the shared link, or add the relay address.');
    expect(rl.hits).toEqual([]);
  });

  test('unknown code → the relay\'s people\'s words (live shape 404 unknown-code · 12-10)', async () => {
    const r = await redeemOnDevice('ELN-ZZZZ-ZZZZ', { out: () => {}, claudeCode: false, fetch: relay().fetch, policy: { redeem: { defaultRelay: DEFAULT } } });
    expect(!r.ok && r.message).toBe('This code is not valid.');
  });

  test('the packaged policy is what the CLI reads by default', () => {
    expect(bareCodeRelay(undefined)).toMatch(/^https:\/\/\S+$/);
  });
});

/** The registered commands themselves, with only the network swapped (globalThis.fetch → a fake relay at the packaged policy's
 *  default address) — so dropping the wiring in either command fails here. */
describe('registered commands — `eln ai code <CODE>` · `eln grant redeem <CODE> --yes`', () => {
  const POLICY_RELAY = loadGrantPolicy().redeem.defaultRelay!;
  const withRelay = async (body: (hits: string[]) => Promise<void>) => {
    const rl = relay();
    const real = globalThis.fetch;
    globalThis.fetch = rl.fetch;
    try { await body(rl.hits); } finally { globalThis.fetch = real; }
  };
  const quietPc = (): AiConnectDeps => ({ platform: 'linux', env: {}, home: dir, exists: () => false, loginState: async () => 'not-installed', vaultIds: async () => [], totalMemoryGb: () => 16, codeSeats: () => [] } as unknown as AiConnectDeps);

  test('eln ai code ELN-… → preview ⊕ redeem at the policy relay', async () => {
    await withRelay(async (hits) => {
      const program = new Command().exitOverride();
      let code = 0; const lines: string[] = [];
      registerAiConnectCommand(program, { detect: quietPc, out: (l) => lines.push(l), setExitCode: (c) => { code = c; } });
      await program.parseAsync(['node', 'eln', 'ai', 'code', 'ELN-ABCD-EFGH']);
      expect(code).toBe(0);
      expect(hits.slice(0, 2)).toEqual([`${POLICY_RELAY}/v1/grant/preview`, `${POLICY_RELAY}/v1/grant/redeem`]);
    });
  });

  test('eln grant redeem ELN-… --yes → preview ⊕ redeem at the policy relay', async () => {
    await withRelay(async (hits) => {
      const program = new Command().exitOverride();
      registerGrantCommands(program);
      // #49365 sets up Meshy for the redeemed seat; its device files stay in this universe.
      const device = spyOn(codexSetup, 'localCodexDeps').mockReturnValue({ home: dir, platform: 'linux', env: {} });
      let exited: number | string | undefined | null;
      const exit = spyOn(process, 'exit').mockImplementation(c => { exited = c ?? 0; throw new Error('exit'); });
      const write = spyOn(process.stdout, 'write').mockReturnValue(true);
      try { await program.parseAsync(['node', 'eln', 'grant', 'redeem', 'ELN-ABCD-EFGH', '--yes']).catch((e) => { if ((e as Error).message !== 'exit') throw e; }); }
      finally { exit.mockRestore(); write.mockRestore(); device.mockRestore(); }
      expect(exited).toBe(0);
      expect(readFileSync(join(dir, '.codex', 'config.toml'), 'utf8')).toContain(`${POLICY_RELAY}/mcp`);
      expect(hits).toEqual([`${POLICY_RELAY}/v1/grant/preview`, `${POLICY_RELAY}/v1/grant/redeem`]);
    });
  });
});
