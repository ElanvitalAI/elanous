import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MsgStore, canonicalMessageAddress } from '../../../msg/msg-store.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { loadCard } from '../../../loop-agent/card.js';
import { loadSelfAuthority, selfBreachLogPath, selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { leverPullsInHour } from '../../../kit/elan-organ/lever-pulls.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTick } from '../../../kit/elan-organ/rx-levers-live.js';
import { loadActDoors } from '../../../kit/elan-organ/act-doors.js';
import { loadAuthority, subRxTick, leverLogPath } from '../../../kit/elan-organ/rx-sub-hook.js';
import { applyOrgChange, loadOrgMap, orgDuty, orgTreeLines, validateOrg, writeOrgChange } from '../../../org/org-map.js';
import { messageRouteFor, unsupportedLoopAddressNotice } from '../../../loops/msg-address.js';
import { lintLiaisonMap, lintRnr, loadLiaisonMap, mainAddress } from '../../../kit/liaison/index.js';
import { formatMessage } from '../../../cli/msg-list-cli.js';
import { seatMailDigestLine } from '../../../tui/seat-mail-digest.js';

test('stage leads share mail, installed bodies, authority and historical pull limits', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'lead-'));
  const store = new MsgStore(':memory:');
  try {
    const judge = 'JUDGE-BUTLER';
    const train = 'TRAIN-MANAGER';
    const review = 'REVIEW-LOOP';
    store.post({ from: 'TC', to: judge, body: 'Check the evidence' });
    expect(store.list('JUDGE-LEAD').map(m => [m.to, m.body])).toEqual([[review, 'Check the evidence']]);
    expect(canonicalMessageAddress('loop:gate-desk')).toBe('GATE-DESK');
    expect(() => canonicalMessageAddress('loop:unknown-lead')).toThrow();
    expect(loadCard('land-lead').address).toBe(train);
    expect(agentHome(stateRoot, 'land-lead')).toBe(join(stateRoot, 'loop-agents', 'train-manager'));

    const now = new Date('2026-12-19T10:00:00Z');
    const pull = () => ({ ok: true, why: 'synthetic receipt' });
    const flow = { kpi: 'train_throughput', dir: 'at_least' as const, value: 0, target: 1 };
    const inputs = { stateRoot, now, flow, levers: { 'land-order-pin': { pull } } };
    expect(loadSelfAuthority('tc', 'land-order-pin')?.owner).toBe(train);
    expect(selfBreachTick({ ...inputs, actor: 'LAND-LEAD' }).pulled.map(p => p.lever)).toEqual(['land-order-pin']);
    expect(selfBreachTick({ ...inputs, actor: 'UNKNOWN-LEAD' }).pulled).toEqual([]);

    const old = join(stateRoot, 'elan', 'self-breach', review + '.jsonl');
    const kpi = 'review_oldest_queued_min';
    const lever = 'review-queued-refire';
    const history = JSON.stringify({ at: '2026-12-19T09:30:00Z', actor: review, kpi, lever, result: 'pulled', value: 60 });
    mkdirSync(dirname(old), { recursive: true });
    writeFileSync(old, history + '\n');
    expect(leverPullsInHour(stateRoot, 'REVIEW-LEAD', lever, now.getTime()).self).toBe(1);
    const tick = selfBreachTick({ stateRoot, now, actor: 'REVIEW-LEAD', flow: { kpi, dir: 'at_most', value: 45, target: 30 }, levers: { [lever]: { pull } } });
    expect(tick.verified.map(v => v.ok)).toEqual([true]);
    const rows = readFileSync(selfBreachLogPath(stateRoot, 'REVIEW-LEAD'), 'utf8').trim().split('\n');
    expect(JSON.parse(rows.at(-1)!)).toMatchObject({ actor: review, result: 'pulled' });
    expect(rows[0]).toBe(history);
    expect(rows.join('')).not.toContain('-LEAD');
  } finally { store.close(); rmSync(stateRoot, { recursive: true, force: true }); }
});


const legacy = 'REVIEW-LOOP';
const lead = 'JUDGE-LEAD';
for (const address of [legacy, lead]) {
  test(`live prescription addressed to ${address} is executed once by the canonical lead`, () => {
    const root = mkdtempSync(join(tmpdir(), 'lead-rx-'));
    try {
      const now = new Date('2026-12-17T05:00:00Z');
      const home = agentHome(root, 'judge-butler');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), queue: [{ cell: 'EV-1', lane: 'evidence', reason: 'missing' }] }));
      const file = prescriptionsPath(root, 'tc');
      const id = 'tc:stage-jam:judge:judge-queue-jam@2026-12-17T04:10:00.000Z';
      appendRx(file, [rxRow({ id, actor: address, elan: 'TC', kpi: 'judge_queue_median_wait', symptom: 'jam', door: 'judge',
        due: '2026-12-17T06:00:00.000Z', verify: 'judge_queue_median_wait measured', succession: ['COS', 'OP'] }, now, loadElanLedgerPolicy())]);
      // #49258: aliases route mail; only the canonical actor executes its TC prescription.
      if (address !== legacy) {
        const pending = readRx(file);
        expect(liveSubRxTick(root, address, now)).toEqual({ result: null, why: null });
        expect(readRx(file)).toEqual(pending);
        expect(existsSync(leverLogPath(root, legacy))).toBe(false);
      }
      expect(liveSubRxTick(root, legacy, now).result?.pulled.map(p => [p.rx, p.lever])).toEqual([[id, 'judge-evidence-rerequest']]);
      expect(readRx(file).map(r => r.status)).toEqual(['done']);
      expect(readFileSync(file, 'utf8')).not.toContain('-LEAD');
      expect(readFileSync(join(root, 'elan', 'rx-levers', 'REVIEW-LOOP.jsonl'), 'utf8')).not.toContain('-LEAD');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`pre-upgrade inbox via ${address} shares cursor and individual ACKs`, () => {
    const store = new MsgStore(':memory:');
    try {
      for (const body of ['past', 'done', 'pending']) store.db.query("INSERT INTO msg_messages(sender,recipient,body,created_at) VALUES ('TC',?,?,datetime('now'))").run(legacy, body);
      store.db.query('INSERT INTO msg_cursors VALUES (?,1)').run(legacy);
      store.db.query("INSERT INTO msg_message_acks VALUES (2,?,'done')").run(legacy);
      expect(store.getCursor(address)).toBe(1);
      expect(store.explicitAck(address, 2)).toBe('done');
      expect(store.unreadCount(address)).toBe(1);
      expect(store.list(address, store.getCursor(address)).map(m => m.body)).toEqual(['pending']);
      expect(store.ackMessage(address, 3)).toBe(true);
      const other = address === lead ? legacy : lead;
      expect(store.messageStatus(other, 3)).toBe('acked');
      expect(store.unreadCount(other)).toBe(0);
    } finally { store.close(); }
  });
}


test('TC validates elastic judge doors under either owner spelling and leaves them to the judge', () => {
  const root = mkdtempSync(join(tmpdir(), 'lead-doors-'));
  try {
    const path = join(root, 'authority.yaml');
    for (const owner of [legacy, lead]) {
      const decision = { owner, mode: 'act', door: 'request scene', undo: 'cancel job', verify: 'greens_per_hour >= 1',
        per_hour_floor: 2, per_hour_ceiling: 7 };
      writeFileSync(path, JSON.stringify({ organs: { tc: { decisions: { 'judge-scene-request': decision } } } }));
      expect(loadActDoors('tc', path)).toEqual([]);
      for (const read of [loadAuthority, loadSelfAuthority]) {
        expect(read('tc', 'judge-scene-request', path)).toMatchObject({
          owner: legacy, perHourMax: 2, guards: { floor: 2, ceiling: 7 },
        });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});


for (const [canonical, alias] of [
  ['REVIEW-LOOP', 'JUDGE-LEAD'], ['TRAIN-MANAGER', 'LAND-LEAD'],
  ['REVIEW-LOOP', 'REVIEW-LEAD'], ['GATE-DESK', 'GATE-LEAD'],
] as const) {
  test(`${alias} shares one stored inbox, reply ACK and cursor with ${canonical}`, () => {
    const store = new MsgStore(':memory:');
    try {
      expect(canonicalMessageAddress('loop:' + alias)).toBe(canonical);
      expect(unsupportedLoopAddressNotice('loop:' + alias)).toBeNull();
      expect(messageRouteFor(alias)).toEqual(messageRouteFor(canonical));
      expect(mainAddress(loadLiaisonMap()!, alias)).toBe(canonical);
      const original = store.post({ from: 'TC', to: canonical, body: 'Evidence?' });
      const other = store.post({ from: 'TC', to: alias, body: 'Next' });
      expect(store.list(alias)).toEqual(store.list(canonical));
      expect(store.unreadCount(alias)).toBe(2);
      const reply = store.post({ from: alias, to: 'TC', body: 'Ready', kind: 'reply', replyTo: original.id }, { dedupe: true });
      expect(reply.autoAcked).toBe(original.id);
      expect(store.explicitAck(canonical, original.id)).toBe('acked');
      expect(store.getCursor(alias)).toBe(0);
      expect(store.unreadCount(canonical)).toBe(1);
      expect(store.ackMessage(alias, other.id)).toBe(true);
      expect(store.unreadCount(alias)).toBe(0);
      store.ack(alias, other.id);
      expect(store.getCursor(canonical)).toBe(other.id);
      expect(store.db.query('SELECT sender, recipient FROM msg_messages ORDER BY id').values()).toEqual([
        ['TC', canonical], ['TC', canonical], [canonical, 'TC'],
      ]);
      expect(store.db.query('SELECT recipient FROM msg_message_acks').values()).toEqual([[canonical], [canonical]]);
      expect(store.db.query('SELECT recipient FROM msg_cursors').values()).toEqual([[canonical]]);
      expect(formatMessage(reply)).toContain((canonical === 'REVIEW-LOOP' ? 'REVIEW-LEAD' : alias) + ' → TC');
      expect(seatMailDigestLine({ id: reply.id, sender: reply.from, body: reply.body })).toContain(canonical === 'REVIEW-LOOP' ? 'REVIEW-LEAD' : alias);
    } finally { store.close(); }
  });
}

test('landing declarations, space references and duty moves share the installed seat', () => {
  const root = mkdtempSync(join(tmpdir(), 'lead-org-'));
  try {
    const path = join(root, 'federation.yaml');
    for (const seat of ['TRAIN-MANAGER', 'LAND-LEAD']) {
      writeFileSync(path, `org:\n  duties: { landing: ${seat} }\n  spaces: { landing: { leader: ${seat} } }\n`);
      const { org, errors } = loadOrgMap({ path });
      expect([...errors, ...validateOrg(org)]).toEqual([]);
      expect(orgDuty('landing', { path })).toBe('TRAIN-MANAGER');
      expect(org.spaces.landing?.leader).toBe('TRAIN-MANAGER');
      expect(orgTreeLines(org).join(' ')).toContain('LAND-LEAD');
      const away = applyOrgChange(org, { op: 'move', duty: 'landing', to: 'TC' });
      expect(away.errors).toEqual([]);
      const back = { op: 'move', duty: 'landing', to: seat } as const;
      const moved = applyOrgChange(away.next, back);
      expect(moved.errors).toEqual([]);
      expect(moved.next).toEqual(org);
      writeOrgChange(path, back, moved.next);
      expect(readFileSync(path, 'utf8')).toContain('landing: TRAIN-MANAGER');
      expect(applyOrgChange(org, { ...back, to: 'UNKNOWN-LEAD' }).errors.length).toBeGreaterThan(0);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('subRxTick ignores a stale alias file after a canonical pull and crash', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'lead-crash-'));
  try {
    const now = new Date('2026-12-17T05:00:00Z');
    const id = 'tc:stage-jam:judge:judge-queue-jam@2026-12-17T04:10:00.000Z';
    const file = prescriptionsPath(stateRoot, 'tc');
    appendRx(file, [rxRow({ id, actor: legacy, elan: 'TC', kpi: 'judge_queue_median_wait', symptom: 'jam', door: 'judge',
      due: '2026-12-17T06:00:00.000Z', verify: 'judge_queue_median_wait measured', succession: ['COS', 'OP'] }, now, loadElanLedgerPolicy())]);
    const log = join(stateRoot, 'elan', 'rx-levers', 'REVIEW-LOOP.jsonl');
    expect(leverLogPath(stateRoot, lead)).toBe(log);
    mkdirSync(dirname(log), { recursive: true });
    const lever = 'judge-evidence-rerequest';
    writeFileSync(log, JSON.stringify({ rx: id, lever, at: '2026-12-17T04:55:00Z', result: 'pulled' }));
    writeFileSync(join(dirname(log), 'JUDGE-LEAD.jsonl'), JSON.stringify({ rx: id, lever, at: '2026-12-17T04:45:00Z', result: 'held' }));
    let calls = 0;
    const tick = subRxTick({ stateRoot, now, actor: lead, organIds: ['tc'], levers: {
      [lever]: () => { calls++; return { ok: true, why: 'unexpected' }; },
    } });
    expect(calls).toBe(0);
    expect(tick.pulled.map(p => p.lever)).toEqual([lever]);
    expect(readRx(file)[0]?.status).toBe('done');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('PR-LEAD side accepts stage aliases and rejects unknown actors', () => {
  const map = loadLiaisonMap()!;
  const lead = map.actors.get('RUN-DOCTOR')!;
  expect(lead.side).toEqual(expect.arrayContaining(['REVIEW-LEAD', 'LAND-LEAD']));
  const unknown = (actors = map.actors) => lintLiaisonMap({
    map: { ...map, actors }, targetKeys: [], orgSeats: [], deadOrForwarded: new Map(), loopAgents: [],
  }).filter(f => f.code === 'liaison-unknown-actor' && f.message.startsWith('actors.RUN-DOCTOR:'));
  expect(unknown()).toEqual([]);
  const actors = new Map(map.actors);
  actors.set(lead.address, { ...lead, side: [...lead.side, 'UNKNOWN-LEAD'] });
  expect(unknown(actors).map(f => f.message)).toEqual(['actors.RUN-DOCTOR: UNKNOWN-LEAD is not an actor']);
});

test('R&R actor checks accept stage aliases in every role', () => {
  const map = loadLiaisonMap()!;
  const domains = new Map(map.rnr.domains);
  const domain = domains.get('착지')!;
  domains.set('착지', { ...domain, A: ['LAND-LEAD'], R: ['REVIEW-LEAD'], C: ['LAND-LEAD'], I: ['REVIEW-LEAD'] });
  const findings = lintRnr({ map: { ...map, rnr: { ...map.rnr, domains } }, loopKpis: new Map() });
  expect(findings.filter(f => ['rnr-a-unknown', 'rnr-unknown-party'].includes(f.code))).toEqual([]);
});
