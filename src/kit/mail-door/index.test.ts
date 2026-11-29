// kit/mail-door — expected values are literals (rule 11). The ledger is a real MsgStore in a temp dir; the predicate is the
// shipped graphs/triggers/op-silence-absent.yaml condition, evaluated with the live lastMailAt rule over that ledger.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { openMsgStore, type MsgStore } from '../../msg/msg-store.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../../loops/trigger-conditions.js';
import { MAIL_DOOR_ENV, enterMailDoor, lastTurnMailAt, mailDoorOf, normalizeMailDoor } from './index.js';

const T = Date.parse('2026-11-29T03:00:00.000Z');
const ago = (min: number) => new Date(T - min * 60_000).toISOString();
const stores: MsgStore[] = [];
const ledger = () => { const s = openMsgStore(join(mkdtempSync(join(tmpdir(), 'kit-mail-door-')), 'messages.db')); stores.push(s); return s; };
/** Post one OP mail and pin its time (the store stamps «now»). */
function postAt(s: MsgStore, min: number, body: string, door?: string): number {
  const id = s.post({ from: 'OP', to: 'TC', kind: 'coord', body, ...(door ? { door } : {}) }).id;
  s.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(ago(min), id);
  return id;
}
const doorOf = (s: MsgStore, id: number) => (s.db.query('SELECT door FROM msg_messages WHERE id = ?').get(id) as { door: string | null }).door;

afterEach(() => { for (const s of stores.splice(0)) s.close(); delete process.env[MAIL_DOOR_ENV]; });

describe('door id', () => {
  test('one token only · explicit beats the process env · an outer process door is kept', () => {
    expect(normalizeMailDoor(' graph:op-bulletin ')).toBe('graph:op-bulletin');
    expect(normalizeMailDoor('two words')).toBeUndefined();
    expect(normalizeMailDoor(7)).toBeUndefined();
    const env: Record<string, string | undefined> = {};
    expect(mailDoorOf(undefined, env)).toBeUndefined();
    expect(enterMailDoor('trigger-tick', env)).toBe('trigger-tick');
    expect(enterMailDoor('loop-cron:steward-space', env)).toBe('trigger-tick');
    expect(mailDoorOf(undefined, env)).toBe('trigger-tick');
    expect(mailDoorOf('op-wake:op-idle-wake', env)).toBe('op-wake:op-idle-wake');
    expect(() => enterMailDoor('bad id', {})).toThrow('one token');
  });
});

describe('ledger door column', () => {
  test('a turn post stores NULL · an explicit door and the process door are stored and read back', () => {
    const s = ledger();
    const turn = postAt(s, 3, 'turn line');
    const explicit = postAt(s, 2, 'wake line', 'op-wake:op-idle-wake');
    process.env[MAIL_DOOR_ENV] = 'graph:op-bulletin';
    const inherited = postAt(s, 1, 'bulletin line');
    expect(doorOf(s, turn)).toBeNull();
    expect(doorOf(s, explicit)).toBe('op-wake:op-idle-wake');
    expect(doorOf(s, inherited)).toBe('graph:op-bulletin');
    expect(s.getMessage(inherited)?.door).toBe('graph:op-bulletin');
    expect(s.getMessage(turn)?.door).toBeUndefined();
  });

  test('lastTurnMailAt skips door rows (of a kind, when given)', () => {
    const s = ledger();
    postAt(s, 60, 'turn line');
    postAt(s, 5, 'auto line', 'graph:op-pulse');
    expect(lastTurnMailAt(s.db, 'OP')).toBe(Date.parse('2026-11-29T02:00:00.000Z'));
    expect(lastTurnMailAt(s.db, 'OP', 'coord')).toBe(Date.parse('2026-11-29T02:00:00.000Z'));
    expect(lastTurnMailAt(s.db, 'OP', 'bulletin')).toBeNull();
    expect(lastTurnMailAt(s.db, 'TC')).toBeNull();
  });
});

describe('op-silence-absent counts only turn mail', () => {
  const decl = parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/triggers/op-silence-absent.yaml'), 'utf8')) as { loop: { trigger: { condition: { predicate: unknown } } } };
  const pred = parsePredicate(decl.loop.trigger.condition.predicate, 'op-silence-absent');
  const probesOver = (s: MsgStore) => ({
    now: () => new Date(T), handsUpCount: async () => 1,
    lastMailAt: async (from: string, kind?: string) => lastTurnMailAt(s.db, from, kind),
  }) as unknown as ConditionProbes;
  const evaluate = (s: MsgStore) => evaluatePredicate(pred, probesOver(s), { expand: (x) => x, sinceIso: ago(60), memo: {} });

  test('60 min of automatic OP mail only (bulletin · pull · assign · wake) after the last turn = absent', async () => {
    const s = ledger();
    postAt(s, 60, 'OP turn: one decision line');
    postAt(s, 50, '[연방 공보 · graph] facts', 'graph:op-bulletin');
    postAt(s, 30, '[OP · pull] X is prioritized for you', 'trigger-tick');
    postAt(s, 12, '[SEAT-ASSIGN] cell Y → TC', 'loop-cron:steward-space');
    postAt(s, 2, '[OP · idle-with-work] Z idle', 'op-wake:op-idle-wake');
    const r = await evaluate(s);
    expect(r.met).toBe(true);
    expect(r.key).toBe('absent:op-mail@2026-11-29T02:00:00.000Z');
  });

  test('a turn mail inside the window = not absent', async () => {
    const s = ledger();
    postAt(s, 60, 'OP turn: earlier');
    postAt(s, 30, '[OP · pull] X', 'trigger-tick');
    postAt(s, 5, 'OP turn: still here');
    expect((await evaluate(s)).met).toBe(false);
  });
});
