import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cosDoorVerdict, readCosDoorPolicy } from '../mail-door/cos-door.js';
import { opDigestFolds } from '../../msg/op-machine-digest.js';
import {
  appendFedHealthRow, classifyFedHealth, fedHealthDoorClass, fedHealthExempt, fedHealthRow, planFedHealthTelegram, planGuardianPrescriptions,
  readFedHealthPolicy, readFedHealthRows, type FedHealthRow,
} from './index.js';
import { guardianPrescribeFedHealth, postFedHealth, sendFedHealthTelegram } from './live.js';
import { liveIncidentIo, postIncidentMail } from '../incident/live.js';
import { readIntake } from '../cos-capacity/live.js';
import { MsgStore } from '../../msg/msg-store.js';
import { recoverFederationHealth, type SweepObservation } from '../fed-health-sweep/index.js';
import { mkdirSync } from 'node:fs';
import { defaultMsgStorePath } from '../../msg/msg-path.js';

const policy = readFedHealthPolicy()!;
const T0 = new Date('2026-12-12T22:50:00.000Z');
const tmp = (): string => mkdtempSync(join(tmpdir(), 'fh-'));

describe('fed-health-ledger policy', () => {
  test('shipped table parses with the six health classes', () => {
    expect(policy).not.toBeNull();
    expect(policy.classes.map(c => c.id)).toEqual(['kpi-unacted', 'coordinator-contract', 'ops-value-ending', 'resource-saturation', 'release-mismatch', 'diagnosis-misjudge']);
  });
  test('classify: the 12-12 intake keys', () => {
    expect(classifyFedHealth(policy, 'absent:outcome-kpi-breach-unacted@2026-12-12T22:24:00.000Z')?.id).toBe('kpi-unacted');
    expect(classifyFedHealth(policy, 'incident:elan-contradiction:run-doctor:contract-breach')?.id).toBe('coordinator-contract');
    expect(classifyFedHealth(policy, 'elan-contract-defect:review-loop')?.id).toBe('coordinator-contract');
    expect(classifyFedHealth(policy, 'blocked-hands:OP')?.id).toBe('coordinator-contract');
    expect(classifyFedHealth(policy, 'fed-health:resource-saturation')?.id).toBe('resource-saturation');
    expect(classifyFedHealth(policy, 'supply-hole:LAND-REPAIR-45096')).toBeNull();
    expect(classifyFedHealth(policy, 'hand-model-enforce:HAND-04')).toBeNull();
  });
});

describe('rows', () => {
  test('prescribe needs a due (class fills it) · request needs --to · escalate is P0', () => {
    const rx = fedHealthRow(policy, { kind: 'prescribe', from: 'guardian', subject: 'blocked-hands:OP', body: 'x' }, T0);
    expect(rx.owner).toBe('RUN-DOCTOR');
    expect(Date.parse(rx.due!) - T0.getTime()).toBe(60 * 60_000);
    expect(() => fedHealthRow(policy, { kind: 'request', from: 'GUARDIAN', subject: 's', body: 'x' }, T0)).toThrow();
    expect(() => fedHealthRow(policy, { kind: 'prescribe', from: 'OP', subject: 'unknown-thing', body: 'x' }, T0)).toThrow();
    expect(fedHealthRow(policy, { kind: 'escalate', from: 'OP', subject: 'blocked-hands:OP', body: 'x' }, T0).severity).toBe('P0');
  });
  test('append is idempotent by id', () => {
    const root = tmp();
    try {
      const a = appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'blocked-hands:OP', body: 'x', id: 'fh:o:1' }, T0);
      const b = appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'blocked-hands:OP', body: 'y', id: 'fh:o:1' }, new Date(T0.getTime() + 60_000));
      expect([a.fresh, b.fresh]).toEqual([true, false]);
      expect(readFedHealthRows(root, policy)).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('GUARDIAN prescriptions', () => {
  test('one per unprescribed observe · owner line mailed unless the owner is GUARDIAN itself', () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'k', id: 'fh:o:kpi' }, T0);
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'elan-contradiction:dsp:contract-breach', body: 'c', id: 'fh:o:dsp' }, T0);
      const mailed: string[] = [];
      const mail = (_r: string, row: FedHealthRow) => { mailed.push(`${row.to}`); return 1; };
      const first = guardianPrescribeFedHealth(root, new Date(T0.getTime() + 60_000), policy, { mail });
      expect(first.map(r => [r.parent, r.owner])).toEqual([['fh:o:kpi', 'GUARDIAN'], ['fh:o:dsp', 'RUN-DOCTOR']]);
      expect(mailed).toEqual(['RUN-DOCTOR']);
      expect(guardianPrescribeFedHealth(root, new Date(T0.getTime() + 120_000), policy, { mail })).toHaveLength(0);
      expect(planGuardianPrescriptions(policy, readFedHealthRows(root, policy), new Date(T0.getTime() + 25 * 3_600_000))).toHaveLength(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('postFedHealth: report is ledger only · request mails', () => {
    const root = tmp();
    try {
      const mail = () => 7;
      expect(postFedHealth(root, { kind: 'report', from: 'GUARDIAN', to: 'OP', subject: 'blocked-hands:OP', body: 'r' }, T0, policy, { mail }).mailId).toBeNull();
      expect(postFedHealth(root, { kind: 'request', from: 'GUARDIAN', to: 'OP', subject: 'blocked-hands:OP', body: 'q' }, T0, policy, { mail }).mailId).toBe(7);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('telegram fold', () => {
  const p0 = (id: string, at: Date): FedHealthRow => ({ v: 1, id, at: at.toISOString(), kind: 'observe', from: 'INCIDENT', class: 'kpi-unacted', subject: id, severity: 'P0', body: 'b' });
  test('P0 only · one card per fold_min · sent ids not resent', () => {
    const p1: FedHealthRow = { ...p0('p1', T0), severity: 'P1' };
    const first = planFedHealthTelegram(policy, [p0('a', T0), p1], {}, T0);
    expect(first.send && first.rows.map(r => r.id)).toEqual(['a']);
    const folded = planFedHealthTelegram(policy, [p0('a', T0), p0('b', new Date(T0.getTime() + 60_000))], { lastSentAt: T0.toISOString(), sentIds: ['a'] }, new Date(T0.getTime() + 10 * 60_000));
    expect(folded.send).toBe(false);
    const later = planFedHealthTelegram(policy, [p0('a', T0), p0('b', new Date(T0.getTime() + 60_000))], { lastSentAt: T0.toISOString(), sentIds: ['a'] }, new Date(T0.getTime() + 31 * 60_000));
    expect(later.send && later.rows.map(r => r.id)).toEqual(['b']);
  });
  test('live fold writes its state only after a send', async () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'k' }, T0);
      const texts: string[] = [];
      expect((await sendFedHealthTelegram(root, T0, policy, { send: async () => false })).sent).toBe(false);
      expect((await sendFedHealthTelegram(root, T0, policy, { send: async (t) => { texts.push(t); return true; } })).sent).toBe(true);
      expect((await sendFedHealthTelegram(root, new Date(T0.getTime() + 60_000), policy, { send: async () => true })).why).toBe('no unsent P0');
      expect(texts[0]).toContain('연방 건강 P0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('doors never fold a health line', () => {
  test('cos-door passes health refs · folds the rest', () => {
    const door = readCosDoorPolicy()!;
    expect(door.healthExempt).toBeDefined();
    expect(fedHealthExempt(policy, ['incident:absent:outcome-kpi-breach-unacted@x:2026-12-12T22:50:31.999Z:0'])?.id).toBe('kpi-unacted');
    const health = cosDoorVerdict(door, { from: 'INCIDENT', to: 'OP', refs: ['incident:absent:outcome-kpi-breach-unacted@x'] } as never, { verdict: 'digest', reason: 'info' }, 60_000);
    expect(health.action).toBe('pass');
    const other = cosDoorVerdict(door, { from: 'INCIDENT', to: 'OP', refs: ['incident:supply-hole:LAND-REPAIR-1'] } as never, { verdict: 'digest', reason: 'info' }, 60_000);
    expect(other.action).toBe('steward');
  });
  test('HUMAN-CEO original line passes the door to OP even when the router has no verdict (organ mode · #380229)', () => {
    const door = readCosDoorPolicy()!;
    expect(cosDoorVerdict(door, { from: 'HUMAN-CEO', to: 'OP', refs: ['telegram-message:559'] } as never, null, 60_000).action).toBe('pass');
  });
  test('machine digest never parks a fed-health line', () => {
    expect(opDigestFolds({ from: 'GUARDIAN', to: 'OP', kind: 'request', refs: ['fed-health:kpi-unacted'] } as never)).toBe(false);
    expect(opDigestFolds({ from: 'GUARDIAN', to: 'OP', kind: 'request', refs: [] } as never)).toBe(true);
  });
});

// review core scenes (terra · #45910 r1 6f54570d8ebe · r2 bfa3c01dd118) — the live paths; only the outer send ports are doubles
describe('review core scenes (live paths)', () => {
  test('health-intake-reroute: liveIncidentIo.notify keeps a health incident with OP while the intake names another owner', () => {
    const root = tmp();
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, ...(meta ? { meta } : {}) }));
      if (!io?.notify) throw new Error('incident policy unavailable');
      const notice = { kind: 'mail', to: 'OP', role: 'owner', body: 'KPI dropped', mailKind: 'request', actionRequired: true } as const;
      io.notify({ ...notice, key: 'kpi-drop:land', dedupeKey: 'fh-kpi-drop', threadRef: 'incident:kpi-drop:land' });
      const [intake] = readIntake(root);
      expect(intake).toMatchObject({ decision: 'direct' });
      expect(intake?.owner).not.toBe('OP');
      expect(store.list('OP')).toHaveLength(1);
      expect(store.list(intake!.owner!)).toHaveLength(0);
      expect(readFedHealthRows(root, policy).filter(r => r.kind === 'observe').map(r => r.subject)).toEqual(['kpi-drop:land']);
      // a non-health incident is still rerouted by the intake (unchanged)
      io.notify({ ...notice, key: 'subject-lost:x', dedupeKey: 'non-health', threadRef: 'incident:subject-lost:x' });
      expect(store.list('OP')).toHaveLength(1);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  });
  test('prescription-mail-retry: the live sweep retries an undelivered prescription (even past the lookback) and mails it once', () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'elan-contradiction:dsp:contract-breach', body: 'c', id: 'fh:o:dsp' }, T0);
      expect(guardianPrescribeFedHealth(root, new Date(T0.getTime() + 60_000), policy, { mail: () => null })).toHaveLength(1);
      const read = (): number => { const st = new MsgStore(defaultMsgStorePath(root)); try { return st.list('RUN-DOCTOR').length; } finally { st.close(); } };
      const late = new Date(T0.getTime() + policy.prescribeLookbackMs + 3_600_000);
      guardianPrescribeFedHealth(root, late, policy);
      expect(read()).toBe(1);
      guardianPrescribeFedHealth(root, new Date(late.getTime() + 60_000), policy);
      expect(read()).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('unclassified-request-door: a GUARDIAN→OP request with an unmatched subject lands in the real OP box and the COS door passes it', () => {
    const root = tmp();
    try {
      const r = postFedHealth(root, { kind: 'request', from: 'GUARDIAN', to: 'OP', subject: 'unmatched subject zz', body: 'q' }, T0, policy);
      expect(r.row.class).toBe('other');
      expect(r.mailId).not.toBeNull();
      const st = new MsgStore(defaultMsgStorePath(root));
      try {
        const [m] = st.list('OP');
        expect(m?.refs).toContain('fed-health:other');
        const v = cosDoorVerdict(readCosDoorPolicy()!, { from: m!.from, to: 'OP', refs: m!.refs } as never, { verdict: 'digest', reason: 'info' }, 60_000);
        expect(v.action).toBe('pass');
      } finally { st.close(); }
      expect(fedHealthDoorClass(policy, ['fed-health:other'])).toBe('other');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('telegram-first-send-delay: an unsent P0 is sent after a failed send, 31 min later and past the lookback', async () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'k' }, T0);
      const late = new Date(T0.getTime() + policy.telegram.foldMs + 60_000);
      expect((await sendFedHealthTelegram(root, late, policy, { send: async () => false })).sent).toBe(false);
      const texts: string[] = [];
      const past = new Date(T0.getTime() + policy.prescribeLookbackMs + policy.telegram.foldMs + 60_000);
      expect((await sendFedHealthTelegram(root, past, policy, { send: async (t) => { texts.push(t); return true; } })).count).toBe(1);
      expect(texts[0]).toContain('outcome-kpi-breach-unacted');
      expect((await sendFedHealthTelegram(root, new Date(past.getTime() + policy.telegram.foldMs + 60_000), policy, { send: async () => true })).why).toBe('no unsent P0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// delta review scenes (terra · #45910 92fc2567d26f): upgrade without a duplicate mail · a cap-truncated sent id is not re-sent
describe('delta review scenes', () => {
  test('legacy-mail-key: a prescription mailed under the bare row id is not mailed again by the sweep after the upgrade', () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'elan-contradiction:dsp:contract-breach', body: 'c', id: 'fh:o:dsp' }, T0);
      expect(guardianPrescribeFedHealth(root, new Date(T0.getTime() + 60_000), policy, { mail: () => null })).toHaveLength(1);
      const [rx] = readFedHealthRows(root, policy).filter(r => r.kind === 'prescribe');
      const st = new MsgStore(defaultMsgStorePath(root));
      try {
        st.appendWithProvenance({ from: rx!.from, to: rx!.to!, body: 'old line', kind: 'request' } as never, rx!.id);
      } finally { st.close(); }
      guardianPrescribeFedHealth(root, new Date(T0.getTime() + 120_000), policy);
      const st2 = new MsgStore(defaultMsgStorePath(root));
      try { expect(st2.list('RUN-DOCTOR')).toHaveLength(1); } finally { st2.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('sent-id-cap: a P0 whose sent id was cut by sent_ids_max is not re-sent (watermark)', async () => {
    const root = tmp();
    try {
      const capped = { ...policy, telegram: { ...policy.telegram, sentIdsMax: 1 } };
      appendFedHealthRow(root, capped, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@a', body: 'a' }, T0);
      appendFedHealthRow(root, capped, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@b', body: 'b' }, new Date(T0.getTime() + 60_000));
      const t1 = new Date(T0.getTime() + 120_000);
      expect((await sendFedHealthTelegram(root, t1, capped, { send: async () => true })).count).toBe(2);
      const later = new Date(t1.getTime() + capped.telegram.foldMs + 60_000);
      expect((await sendFedHealthTelegram(root, later, capped, { send: async () => true })).why).toBe('no unsent P0');
      appendFedHealthRow(root, capped, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@c', body: 'c' }, later);
      const texts: string[] = [];
      const last = new Date(later.getTime() + capped.telegram.foldMs + 60_000);
      expect((await sendFedHealthTelegram(root, last, capped, { send: async (t) => { texts.push(t); return true; } })).count).toBe(1);
      expect(texts[0]).toContain('@c');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

});

// review r2 core (terra · #45910 9bf2c1e94c94): «sent» is the ledger position of the last send, never a row's own time
describe('review r2 core scenes', () => {
  test('sent-watermark-not-time: a P0 appended after a send with an equal or older `at` is still sent on the next sweep', async () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@a', body: 'a' }, T0);
      const t1 = new Date(T0.getTime() + 120_000);
      expect((await sendFedHealthTelegram(root, t1, policy, { send: async () => true })).count).toBe(1);
      // appended after the send · stamped at the same instant as the sent row and one earlier (late writer · clock skew)
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@same', body: 's', at: T0 }, t1);
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@older', body: 'o', at: new Date(T0.getTime() - 60_000) }, t1);
      const texts: string[] = [];
      const t2 = new Date(t1.getTime() + policy.telegram.foldMs + 60_000);
      expect((await sendFedHealthTelegram(root, t2, policy, { send: async (t) => { texts.push(t); return true; } })).count).toBe(2);
      expect(texts[0]).toContain('@same');
      expect(texts[0]).toContain('@older');
      expect((await sendFedHealthTelegram(root, new Date(t2.getTime() + policy.telegram.foldMs + 60_000), policy, { send: async () => true })).why).toBe('no unsent P0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('sent-id-cap-no-resend: ids cut by sent_ids_max over many sends are never re-sent (no time watermark needed)', async () => {
    const root = tmp();
    try {
      const capped = { ...policy, telegram: { ...policy.telegram, sentIdsMax: 1 } };
      let t = T0.getTime();
      for (const k of ['a', 'b', 'c']) {
        appendFedHealthRow(root, capped, { kind: 'observe', from: 'INCIDENT', subject: `absent:outcome-kpi-breach-unacted@${k}`, body: k, at: T0 }, new Date(t));
        t += capped.telegram.foldMs + 60_000;
        expect((await sendFedHealthTelegram(root, new Date(t), capped, { send: async () => true })).count).toBe(1);
      }
      t += capped.telegram.foldMs + 60_000;
      expect((await sendFedHealthTelegram(root, new Date(t), capped, { send: async () => true })).why).toBe('no unsent P0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('sweep-mail-retry: a prescription whose mail failed is mailed once by the next real recoverFederationHealth sweep', () => {
    const root = tmp();
    try {
      appendFedHealthRow(root, policy, { kind: 'observe', from: 'INCIDENT', subject: 'elan-contradiction:dsp:contract-breach', body: 'c', id: 'fh:o:sweep' }, T0);
      const box = defaultMsgStorePath(root);
      mkdirSync(box, { recursive: true }); // the msg store cannot open: the first mail fails between the two writes
      const obs = { at: T0.toISOString(), actor: 'GUARDIAN', checkedCount: 0, checks: [], findings: [], anomalyCount: 0 } as unknown as SweepObservation;
      recoverFederationHealth(root, obs, 'execute-recover', new Date(T0.getTime() + 60_000));
      expect(readFedHealthRows(root, policy).filter(r => r.kind === 'prescribe')).toHaveLength(1);
      rmSync(box, { recursive: true, force: true });
      const read = (): number => { const st = new MsgStore(defaultMsgStorePath(root)); try { return st.list('RUN-DOCTOR').length; } finally { st.close(); } };
      recoverFederationHealth(root, obs, 'execute-recover', new Date(T0.getTime() + 120_000));
      expect(read()).toBe(1);
      recoverFederationHealth(root, obs, 'execute-recover', new Date(T0.getTime() + 180_000));
      expect(read()).toBe(1);
      expect(readFedHealthRows(root, policy).filter(r => r.kind === 'prescribe')).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
