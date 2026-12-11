import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { receiveInquiry, listInquiries, acceptRelayedInquiry } from '../../../nexus/api/inquiries/inquiry-receptor.js';
import { simCli } from '../../in-process-cli.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/inquiry-receptor-webhook.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/inquiry-receptor-webhook.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tempDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `inquiry-receptor-${label}-`));
  temps.push(dir);
  return dir;
};

describe('INQUIRY-RECEPTOR-WEBHOOK: synthetic POST /api/inquiries emits inquiry.received and fires HMAC-signed webhook (failure-ignored) readable via admin GET', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'INQUIRY-RECEPTOR-WEBHOOK',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir: tempDir(`scene-s${seed}`),
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    });
  }

  test('webhook body carries only public fields and the private contact stays on disk only', async () => {
    const dir = tempDir('public');
    const sent: { body: string; signature: string | null }[] = [];
    const result = await receiveInquiry(
      { name: 'Kim Minsu', email: 'minsu@acme.example', phone: 'test-phone-1', company: 'Acme', message: 'Need a pilot' },
      {
        dir,
        env: { ELANOUS_INQUIRY_WEBHOOK_URL: 'https://relay.sim.invalid/hook', ELANOUS_INQUIRY_WEBHOOK_SECRET: 'sim-secret' },
        fetch: async (_url, init) => {
          sent.push({ body: String(init?.body), signature: new Headers(init?.headers).get('X-Signature') });
          return new Response(null, { status: 204 });
        },
        log: () => {},
      },
    );
    expect(result.status).toBe('received');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).not.toContain('minsu');
    expect(sent[0]!.body).not.toContain('Kim');
    expect(sent[0]!.body).not.toContain('test-phone-1');
    expect(sent[0]!.signature?.startsWith('sha256=')).toBe(true);
    if (result.status !== 'received') return;
    const contact = JSON.parse(readFileSync(join(dir, 'inquiries', result.id, 'contact.private.json'), 'utf8'));
    expect(contact.email).toBe('minsu@acme.example');
    const listed = listInquiries({ dir });
    expect(listed.items.map((i) => i.inquiry.company)).toEqual(['Acme']);
    expect(JSON.stringify(listed)).not.toContain('minsu');
  });

  test('relay rejects a signature that does not match the body and records nothing', () => {
    const dir = tempDir('relay');
    const out = acceptRelayedInquiry('{"type":"inquiry.received"}', 'sha256=00', { dir, env: { ELANOUS_INQUIRY_WEBHOOK_SECRET: 'sim-secret' }, log: () => {} });
    expect(out).toEqual({ status: 'rejected', reason: 'bad-signature' });
    expect(existsSync(join(dir, 'inquiries', 'events.jsonl'))).toBe(false);
  });

  test('INQUIRY-RECEPTOR-WEBHOOK runs GREEN in the test universe (tree CLI · temp config dir)', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'inquiry-receptor-simcli-'));
    temps.push(configDir);
    const result = await simCli(
      ['sim', 'run', 'supervisors/INQUIRY-RECEPTOR-WEBHOOK', '--seeds', '1', '--engine', 'legacy', '--config-dir', configDir],
      { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 90_000, configRoot: configDir },
    );
    const text = `${result.stdout}\n${result.stderr}`;
    expect(result.exitCode, text).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/INQUIRY-RECEPTOR-WEBHOOK');
  }, 120_000);

  test('scene is registered green in its standalone pack and expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('INQUIRY-RECEPTOR-WEBHOOK');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/INQUIRY-RECEPTOR-WEBHOOK']?.expect).toBe('green');
  });
});
