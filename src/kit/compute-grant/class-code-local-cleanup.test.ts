import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseClassSeat } from './cli.js';
import { adoptSeat, readSeats, runImageOnSeat, seatBadge, seatsFile, type SeatEntry } from './client.js';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from './codex-setup.js';

function member(grant: string): SeatEntry {
  return { grant, seat: grant, token: randomUUID(), relay: 'fixture:relay', from: 'Class', jobs: [grant],
    code: 'ELN-ABCD-EFGH', bundle: true, until: '2099-01-01T00:00:00Z', redeemedAt: new Date().toISOString() };
}

test('returning a bundle by member keeps failed seats retryable and other codes and relays intact', async () => {
  const home = mkdtempSync(join(tmpdir(), 'release-'));
  try {
    const seatsPath = seatsFile(home);
    const seats = [member('primary'), member('meshy'), member('runpod'),
      { ...member('other'), code: 'ELN-EFGH-ABCD' }, { ...member('foreign'), relay: 'fixture:other', seat: 'meshy' }];
    for (const seat of seats) await adoptSeat(seat, seatsPath);
    const deps = { seatsPath, codexDeps: { home, platform: process.platform } };
    const failed = await releaseClassSeat({ ...deps, grant: 'primary', fetch: async (_url, init) =>
      new Response(null, { status: new Headers(init?.headers).get('authorization') === 'Bearer ' + seats[2]!.token ? 503 : 200 }) });
    expect(failed.ok).toBe(false);
    const grants = () => readSeats(seatsPath).map(s => s.grant);
    expect(grants()).toEqual(['primary', 'runpod', 'other', 'foreign']);
    expect((await releaseClassSeat({ ...deps, fetch: async () => new Response(null, { status: 401 }) })).ok).toBe(true);
    expect(grants()).toEqual(['other', 'foreign']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('only a confirmed end of the owning seat clears Codex, including image relay 401', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ended-'));
  try {
    const codex = { home, platform: process.platform };
    const seatsPath = seatsFile(home);
    const llm = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'fixture' };
    const seat = { ...member('llm-key'), llm };
    const apply = () => applyClassLlm({ ...llm, apiBase: seat.relay, wireApi: 'responses', key: randomUUID() }, codex, seat.grant);
    const present = () => existsSync(codexEnvPath(home));
    await adoptSeat(seat, seatsPath);
    expect((await apply()).ok).toBe(true);
    const unauthorized = async () => new Response(null, { status: 401 });
    await seatBadge({ ...seat, grant: 'older' }, unauthorized, undefined, codex);
    await seatBadge(seat, async () => new Response(null, { status: 503 }), undefined, codex);
    expect(present()).toBe(true);
    await seatBadge(seat, async () => Response.json({ badge: { until: seat.until } }), () => new Date(seat.until), codex);
    expect(present()).toBe(false);
    expect((await apply()).ok).toBe(true);
    await runImageOnSeat({ seatsPath, prompt: 'fixture', outDir: home, fetch: unauthorized, codex });
    expect(present()).toBe(true); // a bare upstream 401 is not a seat end (r2 S2)
    const revoked = async () => Response.json({ error: { code: 'seat-revoked', message: 'revoked' } }, { status: 403 });
    await runImageOnSeat({ seatsPath, prompt: 'fixture', outDir: home, fetch: revoked, codex });
    expect(present()).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a failed Codex config restore leaves the key and the restore state, and the next undo recovers', async () => {
  const home = mkdtempSync(join(tmpdir(), 'undo-order-'));
  try {
    const codex = { home, platform: process.platform };
    const llm = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'fixture' };
    expect((await applyClassLlm({ ...llm, apiBase: 'fixture:relay', wireApi: 'responses', key: randomUUID() }, codex, 'grant_a')).ok).toBe(true);
    const cfgPath = codexConfigPath(home), envPath = codexEnvPath(home), statePath = codexClassStatePath(home);
    const cfg = readFileSync(cfgPath, 'utf8');
    rmSync(cfgPath, { force: true });
    mkdirSync(cfgPath); // the config cannot be read back: the restore step throws
    await expect(undoClassLlm(llm.envKey, codex, 'grant_a')).rejects.toThrow();
    expect(readFileSync(envPath, 'utf8')).toContain('CLASS_TEST');
    expect(existsSync(statePath)).toBe(true);
    rmSync(cfgPath, { recursive: true, force: true });
    writeFileSync(cfgPath, cfg);
    const retry = await undoClassLlm(llm.envKey, codex, 'grant_a');
    expect(retry.envCleared).toBe(true);
    expect(existsSync(envPath) ? readFileSync(envPath, 'utf8') : '').not.toContain('CLASS_TEST');
    expect(existsSync(statePath)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
