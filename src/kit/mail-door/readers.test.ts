import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadLiaisonMap } from '../liaison/index.js';
import { MsgStore } from '../../msg/msg-store.js';
import { deliverableAddress, MAIL_READERS_FILE, readerRegistryFrom, readerVerdict, readReaderRegistry, readsMail, REPLY_OWNER_REF, READER_DIGEST_REF, type ReaderRegistry } from './readers.js';

const actors = new Map([
  ['OP', { answerable: true as const, up: 'CROWN', kind: 'seat' }],
  ['COS', { answerable: 'budget' as const, up: 'OP', kind: 'loop' }],
  ['TC', { answerable: 'budget' as const, up: 'OP', kind: 'loop' }],
  ['TRAIN-MANAGER', { answerable: 'budget' as const, up: 'COS', kind: 'loop' }],
  ['JUDGE-BUTLER', { answerable: 'budget' as const, up: 'COS', kind: 'loop' }],
  ['JUD', { answerable: true as const, up: 'OP', kind: 'seat' }],
  ['CLAUDE-OP', { answerable: false as const, up: 'OP', kind: 'coach' }],
]);
const reg: ReaderRegistry = readerRegistryFrom({
  policy: { schema: 'mail-readers/1', digest: { window_min: 30 }, no_reader: {
    'LAND-GRAPH': { owner: 'TRAIN-MANAGER', why: 'graph body' },
    CEO: { owner: 'COS', why: 'telegram card only' },
    OPC: { owner: 'OP', probe: true, why: 'seat' },
    ORCHESTRATOR: { owner: 'OP', why: 'steward voice' },
  } },
  actors,
  dormantRoutes: { JUD: 'JUDGE-BUTLER' },
});

describe('reader registry (MAIL-READER-REGISTRY-ONE)', () => {
  test('one registry from three sources · precedence policy ⊕ dormant ⊕ liaison answerable false', () => {
    expect(reg.problems).toEqual([]);
    expect(reg.rows.get('LAND-GRAPH')?.source).toBe('policy');
    expect(reg.rows.get('JUD')?.source).toBe('dormant');
    expect(reg.rows.get('CLAUDE-OP')).toMatchObject({ owner: 'OP', source: 'liaison' });
    expect(reg.readers.has('OP')).toBe(true);
    expect(reg.readers.has('JUD')).toBe(false);
    expect(readsMail(reg, 'HAND-04')).toBe(true);           // unknown = a reader (never diverted)
    expect(deliverableAddress('CLAUDE-OP', reg)).toBe('OP');
    expect(deliverableAddress('TC', reg)).toBe('TC');
  });

  test('a probe row with a live tab reads its mail again (E4)', () => {
    expect(readsMail(reg, 'OPC', () => false)).toBe(false);
    expect(readsMail(reg, 'OPC', () => true)).toBe(true);
    expect(readsMail(reg, 'JUD', (a) => a === 'JUD')).toBe(true);
  });

  test('verdict: machine → hold · turn → forward · signal → forward · readers pass', () => {
    expect(readerVerdict(reg, { from: 'TC', to: 'LAND-GRAPH', door: 'graph:tc-super-agent' })).toMatchObject({ action: 'hold', owner: 'TRAIN-MANAGER', digest: true });
    expect(readerVerdict(reg, { from: 'HAND-04', to: 'LAND-GRAPH' })).toMatchObject({ action: 'forward', to: 'TRAIN-MANAGER', why: 'turn' });
    expect(readerVerdict(reg, { from: 'ORCHESTRATOR', to: 'CEO' })).toMatchObject({ action: 'hold', owner: 'COS' });   // a machine address, no door
    expect(readerVerdict(reg, { from: 'GUARDIAN', to: 'CEO', door: 'graph:guardian', priority: 1 })).toMatchObject({ action: 'forward', why: 'signal' });
    expect(readerVerdict(reg, { from: 'X', to: 'CEO', door: 'd', crownDirective: 'crown-1' })).toMatchObject({ action: 'forward', why: 'signal' });
    expect(readerVerdict(reg, { from: 'X', to: 'CEO', door: 'd', refs: ['block:1', 'reason:R'] })).toMatchObject({ action: 'forward', why: 'signal' });
    expect(readerVerdict(reg, { from: 'TRAIN-MANAGER', to: 'LAND-GRAPH', door: 'd' })).toMatchObject({ action: 'hold', digest: true });   // the owner's own mail is still handed over
    expect(readerVerdict(reg, { from: 'GUARDIAN', to: 'LAND-GRAPH', door: 'd', urgent: true })).toMatchObject({ action: 'forward', why: 'signal' });   // first-class lane
    const withPrefix = readerRegistryFrom({ policy: { schema: 'mail-readers/1', urgent_body_prefixes: ['🚨'], no_reader: { 'LAND-GRAPH': { owner: 'TRAIN-MANAGER', why: 'x' } } }, actors, dormantRoutes: {} });
    expect(readerVerdict(withPrefix, { from: 'GUARDIAN', to: 'LAND-GRAPH', door: 'd', body: '🚨 disk full' })).toMatchObject({ action: 'forward', why: 'signal' });
    expect(readerVerdict(withPrefix, { from: 'GUARDIAN', to: 'LAND-GRAPH', door: 'd', body: 'status ok 🚨 later' })).toMatchObject({ action: 'hold' });   // prefix only
    expect(readerVerdict(reg, { from: 'TC', to: 'COS', door: 'd' })).toEqual({ action: 'pass' });
    expect(readerVerdict(reg, { from: 'TC', to: 'ALL', door: 'd' })).toEqual({ action: 'pass' });
  });

  test('the shipped table parses clean · every owner is a liaison actor that reads', () => {
    const shipped = readReaderRegistry();
    expect(shipped.problems).toEqual([]);
    const map = loadLiaisonMap();
    for (const row of shipped.rows.values()) {
      const owner = deliverableAddress(row.address, shipped, () => false);
      expect(map?.actors.has(owner) ?? false).toBe(true);
      expect(readsMail(shipped, owner)).toBe(true);
    }
    for (const a of ['LAND-GRAPH', 'CEO', 'CLAUDE-OP', 'ORCHESTRATOR', 'GRAPH-TRIGGER', 'TC-ADV', 'JUD', 'WORK-STIMULUS-PULL', 'HOMEOSTASIS', 'RLA', 'BOTTLENECK-DOCTOR', 'TRIGGER-ABSENT', 'OPC']) {
      expect(readsMail(shipped, a, () => false)).toBe(false);
    }
    const raw = parse(readFileSync(MAIL_READERS_FILE, 'utf8')) as { no_reader: Record<string, unknown> };
    const dormant = parse(readFileSync(new URL('../mail-route/hand-routes.yaml', import.meta.url), 'utf8')).dormant.routes as Record<string, string>;
    // an address in both sources names the same owner (one answer to «who owns it»)
    for (const [a, r] of Object.entries(raw.no_reader)) if (dormant[a]) expect((r as { owner: string }).owner).toBe(dormant[a]);
  });
});

describe('MsgStore.post() reads the registry at every door', () => {
  const at = new Date('2026-12-12T07:00:00Z');
  const store = (now = () => at) => new MsgStore(':memory:', { now, readers: reg, readerProbe: () => false });

  test('machine mail to a reader-less address → owner held row ⊕ one digest line · no mail row there', () => {
    const s = store();
    for (let i = 0; i < 5; i++) s.post({ from: 'TC', to: 'LAND-GRAPH', body: `[TC 기관 접수] #${i}`, kind: 'reply', door: 'graph:tc-super-agent' });
    expect(s.list('LAND-GRAPH', 0, 100, { includeAcked: true })).toHaveLength(0);
    const held = s.listReaderHeld({ owner: 'TRAIN-MANAGER' });
    expect(held).toHaveLength(5);
    const digests = s.list('TRAIN-MANAGER', 0, 100, { includeAcked: true });
    expect(digests).toHaveLength(1);
    expect(digests[0]!.refs).toContain(`${READER_DIGEST_REF}LAND-GRAPH`);
    expect((s.db.query('SELECT repeat_count AS n FROM msg_messages WHERE id = ?').get(digests[0]!.id) as { n: number }).n).toBe(5);
    expect(new Set(held.map((h) => h.digestId))).toEqual(new Set([digests[0]!.id]));
  });

  test('a turn reply to a machine address reaches the owner as real mail · machine mail carries reply-owner', () => {
    const s = store();
    const out = s.post({ from: 'LAND-GRAPH', to: 'HAND-04', body: 'pregate red on #1', kind: 'request', door: 'graph:land-graph' });
    expect(out.refs).toContain(`${REPLY_OWNER_REF}TRAIN-MANAGER`);
    const r = s.post({ from: 'HAND-04', to: 'LAND-GRAPH', body: 'fixed · re-run', kind: 'reply', replyTo: out.id });
    expect(r.to).toBe('TRAIN-MANAGER');
    expect(r.refs).toContain('forwarded-from:LAND-GRAPH');
  });

  test('appendWithProvenance holds once per key', () => {
    const s = store();
    const a = s.appendWithProvenance({ from: 'ORCHESTRATOR', to: 'CEO', body: '[행정관 · OP] exception', kind: 'steward-exception' }, 'steward:ceo:1');
    const b = s.appendWithProvenance({ from: 'ORCHESTRATOR', to: 'CEO', body: '[행정관 · OP] exception', kind: 'steward-exception' }, 'steward:ceo:1');
    expect(a.id).toBe(0);
    expect(b.digested).toBe(a.digested!);
    expect(s.listReaderHeld({ owner: 'COS' })).toHaveLength(1);
  });

  test('postIdempotent reads the registry · held once per requestId · the whole envelope is kept', () => {
    const s = store();
    const env = { from: 'TC', to: 'LAND-GRAPH', body: 'answer', kind: 'reply', door: 'graph:tc-super-agent', correlationId: 'corr-1', deadlineAt: '2026-12-12T09:00:00.000Z', doneWhen: 'merged',
      result: { state: 'done' as const, summary: 'landed' }, provenance: { universe: 'test' as const, source: 'sim' as const, device: 'supervisors', scenario: 'held' } };
    const a = s.postIdempotent('req-1', env);
    const b = s.postIdempotent('req-1', env);
    expect(a.id).toBe(0);
    expect(b.digested).toBe(a.digested!);
    expect(s.list('LAND-GRAPH', 0, 100, { includeAcked: true })).toHaveLength(0);
    const held = s.listReaderHeld({ owner: 'TRAIN-MANAGER' });
    expect(held).toHaveLength(1);
    expect(held[0]!.envelope).toMatchObject({ correlationId: 'corr-1', deadlineAt: '2026-12-12T09:00:00.000Z', doneWhen: 'merged', kind: 'reply',
      result: { state: 'done', summary: 'landed' }, provenance: { universe: 'test', source: 'sim', device: 'supervisors', scenario: 'held' } });
    expect(() => s.postIdempotent('req-1', { ...env, body: 'other answer' })).toThrow(/payload conflict/);
    expect(() => s.postIdempotent('req-1', { ...env, to: 'TC' })).toThrow(/payload conflict/);   // a retry the registry would not hold
  });

  test('a digest the owner already read is closed — the next held mail opens a new line', () => {
    const s = store();
    s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'one', kind: 'reply', door: 'graph:tc-super-agent' });
    const [first] = s.list('TRAIN-MANAGER', 0, 100);
    s.ackMessage('TRAIN-MANAGER', first!.id);
    s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'two', kind: 'reply', door: 'graph:tc-super-agent' });
    const unread = s.list('TRAIN-MANAGER', 0, 100);
    expect(unread).toHaveLength(1);
    expect(unread[0]!.id).not.toBe(first!.id);
  });

  test('a digest read through the cursor is closed too', () => {
    const s = store();
    s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'one', kind: 'reply', door: 'graph:tc-super-agent' });
    const [first] = s.list('TRAIN-MANAGER', 0, 100);
    s.db.query('INSERT OR REPLACE INTO msg_cursors(recipient, last_id) VALUES (?, ?)').run('TRAIN-MANAGER', first!.id);
    s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'two', kind: 'reply', door: 'graph:tc-super-agent' });
    expect(s.list('TRAIN-MANAGER', 0, 100).filter((m) => m.id > first!.id)).toHaveLength(1);
  });

  test('postIdempotent on an older held table: a plain post works and a held retry still answers', () => {
    const s = store();
    s.db.exec(`CREATE TABLE msg_reader_held (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, recipient TEXT NOT NULL, sender TEXT NOT NULL, kind TEXT, intent TEXT,
      door TEXT, body TEXT NOT NULL, refs_json TEXT, reply_to INTEGER, provenance_key TEXT, created_at TEXT NOT NULL, digest_id INTEGER)`);
    expect(s.postIdempotent('plain-1', { from: 'TC', to: 'COS', body: 'hi', kind: 'request' }).id).not.toBe(0);
    const env = { from: 'TC', to: 'LAND-GRAPH', body: 'token sk-aaaaaaaaaaaaaaaaaaaaaaaa', kind: 'reply', door: 'graph:tc-super-agent' };
    const a = s.postIdempotent('held-1', env);
    expect(s.postIdempotent('held-1', env).digested).toBe(a.digested!);
    expect(() => s.postIdempotent('held-1', { ...env, body: 'token sk-bbbbbbbbbbbbbbbbbbbbbbbb' })).toThrow(/payload conflict/);   // masks alike, differs
    s.db.query("UPDATE msg_reader_held SET payload_sha = NULL WHERE provenance_key = 'request:held-1'").run();   // a row from before the sha column
    expect(() => s.postIdempotent('held-1', env)).toThrow(/payload conflict/);   // the body was redacted → equality not provable
    const plain = { from: 'TC', to: 'LAND-GRAPH', body: 'plain answer', kind: 'reply', door: 'graph:tc-super-agent' };
    const p1 = s.postIdempotent('held-2', plain);
    s.db.query("UPDATE msg_reader_held SET payload_sha = NULL WHERE provenance_key = 'request:held-2'").run();
    expect(p1.id).toBe(0);
    expect(() => s.postIdempotent('held-2', plain)).toThrow(/payload conflict/);   // no sha → sameness never assumed
  });

  test('an older held table without envelope_json is migrated on the next hold', () => {
    const s = store();
    s.db.exec(`CREATE TABLE msg_reader_held (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, recipient TEXT NOT NULL, sender TEXT NOT NULL, kind TEXT, intent TEXT,
      door TEXT, body TEXT NOT NULL, refs_json TEXT, reply_to INTEGER, provenance_key TEXT, created_at TEXT NOT NULL, digest_id INTEGER)`);
    expect(() => s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'x', kind: 'reply', door: 'graph:tc-super-agent' })).not.toThrow();
    expect(s.listReaderHeld({ owner: 'TRAIN-MANAGER' })[0]!.envelope).toMatchObject({ body: 'x' });
  });

  test('a rolled-back outer transaction that created the held table does not break the next hold', () => {
    const s = store();
    try { s.db.transaction(() => { s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'x', kind: 'reply', door: 'graph:tc-super-agent' }); throw new Error('rollback'); })(); } catch { /* rolled back */ }
    expect(() => s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'y', kind: 'reply', door: 'graph:tc-super-agent' })).not.toThrow();
    expect(s.listReaderHeld({ owner: 'TRAIN-MANAGER' })).toHaveLength(1);
  });

  test('registry off (scratch store) = exact old behaviour', () => {
    const s = new MsgStore(':memory:', { now: () => at });
    const m = s.post({ from: 'TC', to: 'LAND-GRAPH', body: 'x', door: 'graph:tc-super-agent' });
    expect(m.to).toBe('LAND-GRAPH');
    expect(m.id).not.toBe(0);
  });
});
