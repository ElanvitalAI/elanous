import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runImageOnSeat, type SeatEntry } from './client.js';

const RELAY_A = 'http://relay-a.test';
const RELAY_B = 'http://relay-b.test';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16, 1)]);

function makeSeat(id: string, relay: string, token: string, until: string, withLlm = true): SeatEntry {
  return {
    relay,
    grant: `grant-${id}`,
    seat: `seat-${id}`,
    token,
    from: `Class ${id}`,
    jobs: ['llm-key'],
    until,
    redeemedAt: '2027-01-04T00:00:00.000Z',
    ...(withLlm ? {
      llm: {
        provider: 'openrouter',
        envKey: 'ELANOUS_CLASS_TOKEN',
        profile: 'elanous-class',
        providerId: 'elanous-class',
        model: 'vendor/image-sim',
        limit: '$2.00',
        expiresAt: until,
      },
    } : {}),
  };
}

test('runImageOnSeat returns the exact active LLM seat used for the request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'client-image-seat-'));
  try {
    const now = () => Date.parse('2027-01-04T01:00:00Z');
    const seatsPath = join(dir, 'seats.json');
    const expired = makeSeat('expired', RELAY_A, 'tok-expired', '2026-01-01T00:00:00.000Z', true);
    const nonLlm = makeSeat('non-llm', RELAY_A, 'tok-non-llm', '2027-01-04T14:59:59.000Z', false);
    const activeA = makeSeat('active-a', RELAY_A, 'tok-active-a', '2027-01-04T14:59:59.000Z', true);
    const activeB = makeSeat('active-b', RELAY_B, 'tok-active-b', '2027-01-04T14:59:59.000Z', true);
    await writeFile(seatsPath, JSON.stringify({ seats: [expired, nonLlm, activeA, activeB], pending: [] }));

    const seen: { url: string; auth: string | null }[] = [];
    const fakeFetch = async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return Response.json({ data: [{ b64_json: PNG.toString('base64') }], usage: { cost: 0.039 } });
    };

    const outDir = join(dir, 'out');
    const result = await runImageOnSeat({
      seatsPath,
      prompt: 'a paper crane',
      outDir,
      name: 'crane',
      fetch: fakeFetch,
      now,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok result');
    expect(result.path).toBe(join(outDir, 'crane.png'));
    expect(result.bytes).toBe(PNG.length);
    expect(result.costUsd).toBe(0.039);
    expect(result.seat).toEqual(activeA);
    expect(seen).toEqual([{ url: `${RELAY_A}/llm/openai/v1/images`, auth: `Bearer ${activeA.token}` }]);
    expect(await readFile(result.path)).toEqual(PNG);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
