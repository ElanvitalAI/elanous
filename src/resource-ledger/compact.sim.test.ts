// RESOURCE-LEDGER-COMPACT sim — 12-06: 132 MB · 82 % closed allocation triples, read whole inside the ledger lock by every grant.
// Scenes: old closed allocations leave whole (byte-for-byte archive) · open / recent / queued ones stay · world and policy rows stay ·
// a row appended between the read and the lock survives · the allocator's own fold reads the same day after compaction · small ledger skipped.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactPolicyPath, compactResourceLedger, finishCompaction, parseCompactPolicy, planCompaction } from './compact.js';
import { readResourceLedger } from './resource-ledger.js';
import { foldAllocations } from '../allocation/fold.js';

const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
const NOW = new Date('2026-12-06T06:00:00Z');
const hAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const who = { kind: 'seat', id: 'OP', source: 'env:ELANOUS_TRACK', chain: [] };
const triple = (id: string, h: number, closed: 'release' | 'reclaim' | null) => [
  { event: 'alloc.reserve', at: hAgo(h + 1), id, who, purpose: { kind: 'work' }, resource: { type: 'llm', provider: 'codex' }, amount: {}, ttlMs: 3_600_000, consumer: 'test' },
  { event: 'alloc.grant', at: hAgo(h + 1), id, resource: { type: 'llm', provider: 'codex' }, expiresAt: hAgo(h), mode: 'granted', reason: 'sim', alerts: [] },
  ...(closed === 'release' ? [{ event: 'alloc.release', at: hAgo(h), id, by: 'sim', usage: { basis: 'caller' } }] : []),
  ...(closed === 'reclaim' ? [{ event: 'alloc.reclaim', at: hAgo(h), id, by: 'sim', reason: 'ttl-expired' }] : []),
];
const world = { event: 'world-actor', at: hAgo(200), by: 'loop:guardian/lease', actor: { id: 'host:minim5', kind: 'host', mode: 'owner', registered: true, host: 'minim5', meta: {} } };

describe('closed allocations past retention leave the live ledger whole', () => {
  test('pure plan: an old released and an old reclaimed allocation move · open, recent and other rows stay', () => {
    const rows = [...triple('a-old', policy.retainClosedAllocHours + 5, 'release'), ...triple('b-reclaimed', policy.retainClosedAllocHours + 1, 'reclaim'),
      ...triple('c-recent', 2, 'release'), ...triple('d-open', policy.retainClosedAllocHours + 9, null), world];
    const p = planCompaction(rows.map(r => JSON.stringify(r)), NOW.getTime() - policy.retainClosedAllocHours * 3_600_000);
    expect(p.ids).toBe(2);
    expect(rows.filter((_, i) => p.moved[i]).map(r => `${r.event}:${(r as { id?: string }).id}`)).toEqual([
      'alloc.reserve:a-old', 'alloc.grant:a-old', 'alloc.release:a-old', 'alloc.reserve:b-reclaimed', 'alloc.grant:b-reclaimed', 'alloc.reclaim:b-reclaimed']);
  });

  test('live: archive holds the moved rows byte for byte · a row appended during the run survives · the day\'s fold is unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-compact-')); mkdirSync(join(dir, 'resource-ledger'));
    const path = join(dir, 'resource-ledger', 'events.jsonl');
    const rows = [world, ...Array.from({ length: 40 }, (_, i) => triple(`old-${i}`, policy.retainClosedAllocHours + 1 + i, 'release')).flat(),
      ...triple('today', 3, 'release'), ...triple('open-now', 1, null)];
    writeFileSync(path, rows.map(r => `${JSON.stringify(r)}\n`).join(''));
    const beforeFold = foldAllocations(readResourceLedger(path), NOW).filter(r => ['today', 'open-now'].includes(r.id)).map(r => `${r.id}:${r.state}`);
    // a writer appends between the unlocked read and the lock — the tail copy inside the lock carries it over
    const r = compactResourceLedger(path, { ...policy, minBytes: 0 }, NOW, { beforeLock: () => appendFileSync(path, `${JSON.stringify(triple('after', 0, null)[0])}\n`) });
    expect(r.outcome).toBe('compacted');
    expect(r.movedRows).toBe(40 * 3);
    const archived = readFileSync(r.segment!, 'utf8').trim().split('\n');
    expect(archived).toEqual(rows.filter(x => String((x as { id?: string }).id ?? '').startsWith('old-')).map(x => JSON.stringify(x)));
    const live = readResourceLedger(path);
    expect(live.map(e => `${e.event}:${(e as { id?: string }).id ?? ''}`)).toEqual(['world-actor:', 'alloc.reserve:today', 'alloc.grant:today', 'alloc.release:today',
      'alloc.reserve:open-now', 'alloc.grant:open-now', 'alloc.reserve:after']);
    expect(foldAllocations(live, NOW).filter(x => ['today', 'open-now'].includes(x.id)).map(x => `${x.id}:${x.state}`)).toEqual(beforeFold);
    expect(r.afterBytes!).toBeLessThan(r.beforeBytes!);
  });

  test('the tail appended after the read is copied in under the lock (half-written last line included)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-compact-')); mkdirSync(join(dir, 'resource-ledger'));
    const path = join(dir, 'resource-ledger', 'events.jsonl');
    const head = triple('old', policy.retainClosedAllocHours + 2, 'release').map(x => `${JSON.stringify(x)}\n`).join('');
    const partial = JSON.stringify(world);                     // a writer is mid-line: no newline yet
    writeFileSync(path, head + partial);
    const r = compactResourceLedger(path, { ...policy, minBytes: 0 }, NOW);
    expect(r.outcome).toBe('compacted');
    expect(readFileSync(path, 'utf8')).toBe(partial);         // the unfinished line is kept as the tail, untouched
  });

  test('below min_bytes or nothing old: the live file is not rewritten', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-compact-')); mkdirSync(join(dir, 'resource-ledger'));
    const path = join(dir, 'resource-ledger', 'events.jsonl');
    writeFileSync(path, triple('recent', 1, 'release').map(x => `${JSON.stringify(x)}\n`).join(''));
    expect(compactResourceLedger(path, policy, NOW).outcome).toBe('skipped');
    expect(compactResourceLedger(path, { ...policy, minBytes: 0 }, NOW).outcome).toBe('nothing');
  });

  test('the retention stays above every allocator window (24 h)', () => {
    expect(policy.retainClosedAllocHours).toBeGreaterThan(24);
  });
});

describe('review r1 edges — bytes, a second compactor, the node\'s outcome', () => {
  const setup = (body: Buffer | string) => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-compact-')); mkdirSync(join(dir, 'resource-ledger'));
    const path = join(dir, 'resource-ledger', 'events.jsonl'); writeFileSync(path, body); return { dir: join(dir, 'resource-ledger'), path };
  };
  test('non-UTF-8 bytes in kept and moved rows survive byte for byte', () => {
    const bad = Buffer.from([0xff, 0xfe]);
    const old = triple('old', policy.retainClosedAllocHours + 3, 'release').map(x => Buffer.from(`${JSON.stringify(x)}\n`));
    const keptRaw = Buffer.concat([Buffer.from('{"event":"world-sweep","at":"2026-12-01T00:00:00Z","note":"'), bad, Buffer.from('"}\n')]);
    const movedRaw = Buffer.concat([old[0]!.subarray(0, old[0]!.length - 2), Buffer.from(','), Buffer.from('"x":"'), bad, Buffer.from('"}\n')]);
    const { path } = setup(Buffer.concat([keptRaw, movedRaw, old[1]!, old[2]!]));
    const r = compactResourceLedger(path, { ...policy, minBytes: 0 }, NOW);
    expect(r.outcome).toBe('compacted');
    expect(readFileSync(path).equals(keptRaw)).toBe(true);
    expect(readFileSync(r.segment!).equals(Buffer.concat([movedRaw, old[1]!, old[2]!]))).toBe(true);
  });
  test('a second compactor that read before the first renamed does not rename (no tail lost · nothing archived twice)', () => {
    const rows = [...triple('old', policy.retainClosedAllocHours + 3, 'release'), world].map(x => `${JSON.stringify(x)}\n`).join('');
    const { dir, path } = setup(rows);
    const r = compactResourceLedger(path, { ...policy, minBytes: 0 }, NOW, { beforeLock: () => {
      // another compactor replaces the file meanwhile, and a writer appends to the new one
      writeFileSync(`${path}.other`, `${JSON.stringify(world)}\n`); renameSync(`${path}.other`, path);
      appendFileSync(path, `${JSON.stringify(triple('late', 0, null)[0])}\n`);
    } });
    expect(r.outcome).toBe('error'); expect(r.why).toContain('replaced since the read');
    expect(readResourceLedger(path).map(e => e.event)).toEqual(['world-actor', 'alloc.reserve']);   // the late row is there
    expect(readdirSync(join(dir, 'archive'))).toEqual([]);                                          // nothing archived
  });
  test('the node: compacted / nothing / skipped are ok and touch the goal · an error is error and never touches it', () => {
    const { dir } = setup('');
    for (const outcome of ['compacted', 'nothing', 'skipped'] as const) expect(finishCompaction(dir, { at: NOW.toISOString(), outcome })).toMatchObject({ outcome: 'ok', result: outcome });
    expect(existsSync(join(dir, 'compact.json'))).toBe(true);
    const { dir: d2 } = setup('');
    expect(finishCompaction(d2, { at: NOW.toISOString(), outcome: 'error', why: 'x' }).outcome).toBe('error');
    expect(existsSync(join(d2, 'compact.json'))).toBe(false);
    expect(existsSync(join(d2, 'compact-error.json'))).toBe(true);
    expect(finishCompaction(join(d2, 'no', 'such', 'dir'), { at: NOW.toISOString(), outcome: 'nothing' }).outcome).toBe('error');
  });
});
