import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy as loadLandIncidentPolicy } from '../../land-graph/lane-order.js';
import {
  isActionRequiredRefusal,
  reconcileIncidents,
  type IncidentPostOpts,
  type Refusal,
} from '../../land-graph/refusal-incident.js';
import { MsgStore } from '../../msg/msg-store.js';
import { loadIncidentPolicy, raise, resolve, tick, type IncidentIo } from './index.js';
import { liveIncidentIo, postIncidentMail } from './live.js';

const seat = (...parts: string[]) => parts.join('-');
const t0 = Date.parse('2026-12-01T10:00:00.000Z');
const atMin = (m: number) => new Date(t0 + m * 60_000); // 출처: #41465 unit conversion (1 minute in ms)

describe('INCIDENT-MAIL-KIND-EVENT: event vs request split + same-incident threading', () => {
  test('shipped kit/incident policy declares mail default_kind=event, action_required_kind=request, thread_ref_prefix=incident:', () => {
    const { policy, error } = loadIncidentPolicy();
    expect(error).toBeNull();
    expect(policy?.mail).toEqual({
      defaultKind: 'event',
      actionRequiredKind: 'request',
      threadRefPrefix: 'incident:',
    });
  });

  test('informational incident mails go as kind=event (0 actionable unread for hand) while action-required stay kind=request with deadline', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-mail-kind-'));
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const worker = seat('WORK', '01');
      const io = liveIncidentIo(dir, (key, to, body, meta) => {
        postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, ...(meta ? { meta } : {}) });
      })!;
      expect(io).not.toBeNull();

      // 1) Informational / observer incident (actionRequired omitted/false) -> kind=event, 0 actionable unread
      const infoRes = raise(io, {
        key: 'pr-501-review-required',
        owner: worker,
        severity: 'P2',
        detail: 'security-4 review queued in review-loop',
        by: 'land-graph',
      }, atMin(0));
      expect(infoRes.outcome).toBe('opened');
      expect(infoRes.notices[0]?.mailKind).toBe('event');
      expect(infoRes.notices[0]?.actionRequired).toBe(false);
      expect(infoRes.notices[0]?.threadRef).toBe('incident:pr-501-review-required');

      const allAfterInfo = store.list(worker, 0, 100, { includeAcked: true });
      expect(allAfterInfo).toHaveLength(1);
      expect(allAfterInfo[0]?.kind).toBe('event');
      expect(allAfterInfo[0]?.needsAck).toBe(false);
      expect(allAfterInfo[0]?.deadlineAt).toBeUndefined();
      // Hand has ZERO actionable unread from informational incident alerts
      expect(store.actionableUnreadCount(worker)).toBe(0);

      // 2) Action-required incident (owner must fix code) -> kind=request with deadlineAt, counts as 1 actionable unread
      const actRes = raise(io, {
        key: 'pr-502-pregate-red',
        owner: worker,
        severity: 'P1',
        detail: 'changed-tsc failed on PR #502',
        by: 'land-graph',
        actionRequired: true,
      }, atMin(1));
      expect(actRes.outcome).toBe('opened');
      expect(actRes.notices[0]?.mailKind).toBe('request');
      expect(actRes.notices[0]?.actionRequired).toBe(true);

      const allAfterAct = store.list(worker, 0, 100, { includeAcked: true });
      expect(allAfterAct).toHaveLength(2);
      const reqMsg = allAfterAct.find((m) => m.correlationId === 'incident:pr-502-pregate-red');
      expect(reqMsg?.kind).toBe('request');
      expect(reqMsg?.needsAck).toBe(true);
      expect(reqMsg?.deadlineAt).toBe(atMin(61).toISOString());
      expect(store.actionableUnreadCount(worker)).toBe(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('failed readbacks notify their detector-owner without changing ordinary self-notification suppression', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-readback-mail-'));
    try {
      const sent: { key: string; to: string }[] = [];
      const io = liveIncidentIo(dir, (key, to) => { sent.push({ key, to }); })!;
      for (const prefix of ['readback', 'unmeasured']) {
        const key = `${prefix}:wake:TEST:msg:1`;
        expect(raise(io, { key, owner: 'OP', severity: 'P1', detail: 'missing readback', by: 'OP' }, atMin(0)).outcome).toBe('opened');
        expect(sent.at(-1)?.to).toBe('OP');
        expect(sent.at(-1)?.key).toStartWith(`incident:${key}:`);
      }
      const count = sent.length;
      expect(raise(io, { key: 'ordinary-self', owner: 'OP', severity: 'P1', detail: 'ordinary fault', by: 'OP' }, atMin(0)).notices).toEqual([]);
      expect(sent).toHaveLength(count);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('merged action requirement persists and escalation remains a timed request', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-merge-action-'));
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const io = liveIncidentIo(dir, (key, to, body, meta) => {
        postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, ...(meta ? { meta } : {}) });
      })!;
      const input = { key: 'merge-action', owner: 'WORK-01', coordinator: 'TC', severity: 'P0', detail: 'fault', by: 'detector' };
      expect(raise(io, input, atMin(0)).notices[0]?.mailKind).toBe('event');
      const merged = raise(io, { ...input, actionRequired: true }, atMin(1));
      expect(merged.outcome).toBe('merged');
      expect(merged.incident?.meta.actionRequired).toBe(true);
      expect(raise(io, { ...input, actionRequired: false }, atMin(2)).incident?.meta.actionRequired).toBe(true);
      const escalated = tick(io, atMin(16));
      expect(escalated.notices[0]?.mailKind).toBe('request');
      const mail = store.list('TC', 0, 100, { includeAcked: true })[0];
      expect(mail?.kind).toBe('request');
      expect(mail?.needsAck).toBe(true);
      expect(mail?.deadlineAt).toBe(atMin(31).toISOString());
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('flood roll-up carries action requirement on creation and subsequent merge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-flood-action-'));
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const io = liveIncidentIo(dir, (key, to, body, meta) => {
        postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, ...(meta ? { meta } : {}) });
      })!;
      for (const detector of ['DETECT-A', 'DETECT-B']) {
        for (let i = 0; i < io.policy.flood.openPerDetectorMax; i++) {
          const input = { key: `${detector}-${i}`, owner: 'WORK-01', severity: 'P0', detail: 'fault', by: detector };
          expect(raise(io, input, atMin(0)).outcome).toBe('opened');
          expect(raise(io, input, atMin(0)).outcome).toBe('merged');
        }
      }
      const base = { owner: 'WORK-01', severity: 'P0', detail: 'fault' };
      const action = raise(io, { ...base, key: 'DETECT-A-90', by: 'DETECT-A', actionRequired: true }, atMin(1));
      expect(action.outcome).toBe('flooded');
      expect(action.notices).toEqual([]);
      expect(action.incident?.owner).toBe('DETECT-A');
      expect(action.incident?.meta.actionRequired).toBe(true);
      expect(action.incident?.meta.deadlineAt).toBe('2026-12-01T10:16:00.000Z');
      const info = raise(io, { ...base, key: 'DETECT-B-91', by: 'DETECT-B' }, atMin(1));
      expect(info.outcome).toBe('flooded');
      expect(info.notices).toEqual([]);
      expect(info.incident?.meta.actionRequired).toBeUndefined();
      const merged = raise(io, { ...base, key: 'DETECT-B-92', by: 'DETECT-B', actionRequired: true }, atMin(2));
      expect(merged.outcome).toBe('flooded');
      expect(merged.notices).toEqual([]);
      expect(merged.incident?.meta.actionRequired).toBe(true);
      const notices = Array.from({ length: 10 }, () => tick(io, atMin(16))).flatMap(result => result.notices);
      for (const key of ['flood:DETECT-A', 'flood:DETECT-B']) {
        const notice = notices.find(item => item.key === key);
        expect(notice?.mailKind).toBe('request');
        expect(notice?.actionRequired).toBe(true);
        expect(notice?.deadlineAt).toBe('2026-12-01T10:31:00.000Z');
      }
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('same-incident escalation and re-open re-notifications chain onto one thread (replyTo root + correlationId)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-thread-'));
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const worker = seat('WORK', '02');
      const io = liveIncidentIo(dir, (key, to, body, meta) => {
        postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, ...(meta ? { meta } : {}) });
      })!;

      // Episode 1 open -> thread root
      raise(io, {
        key: 'pr-600-merge-conflict',
        owner: worker,
        coordinator: 'TC',
        severity: 'P0',
        detail: 'semantic conflict in file A',
        by: 'land-graph',
        actionRequired: true,
      }, atMin(0));

      // Clock expires (15m for P0) -> climbs to coordinator TC in the SAME thread
      const climbed = tick(io, atMin(16));
      expect(climbed.climbed).toEqual(['pr-600-merge-conflict→TC']);

      // Resolve and re-open episode 2 -> re-notification ALSO chains into the SAME thread
      expect(resolve(io, 'pr-600-merge-conflict', { by: worker, why: 'pushed fix' }, atMin(20))).not.toBeNull();
      raise(io, {
        key: 'pr-600-merge-conflict',
        owner: worker,
        coordinator: 'TC',
        severity: 'P0',
        detail: 'semantic conflict re-appeared after main moved',
        by: 'land-graph',
        actionRequired: true,
      }, atMin(25));

      const rows = [
        ...store.list(worker, 0, 100, { includeAcked: true }),
        ...store.list('TC', 0, 100, { includeAcked: true }),
      ].sort((a, b) => a.id - b.id);
      expect(rows).toHaveLength(3);
      const rootId = rows[0]!.id;
      expect(rows[0]!.replyTo).toBeUndefined();
      expect(rows[1]!.replyTo).toBe(rootId);
      expect(rows[2]!.replyTo).toBe(rootId);
      expect(rows.map((r) => r.correlationId)).toEqual([
        'incident:pr-600-merge-conflict',
        'incident:pr-600-merge-conflict',
        'incident:pr-600-merge-conflict',
      ]);
      // All 3 notifications belong to ONE single MsgStore thread
      expect(store.listThread(rootId).map((m) => m.id)).toEqual(rows.map((r) => r.id));
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('LAND-GRAPH reconcileIncidents emits event for non-hand-action classes (review-required) and request + clock for hand-action classes (pregate-red)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'land-incident-kind-'));
    try {
      const policy = loadLandIncidentPolicy()!;
      expect(isActionRequiredRefusal('pregate-red', policy)).toBe(true);
      expect(isActionRequiredRefusal('merge-conflict', policy)).toBe(true);
      expect(isActionRequiredRefusal('needs-finisher', policy)).toBe(true);
      expect(isActionRequiredRefusal('review-required', policy)).toBe(false);
      expect(isActionRequiredRefusal('awaiting-pregate', policy)).toBe(false);

      const worker = seat('WORK', '03');
      const sent: Array<{ to: string; opts: IncidentPostOpts }> = [];
      const refusals: Refusal[] = [
        { pr: 701, head: 'a'.repeat(40), cls: 'review-required', title: 'sec4 pr', fix: 'review-loop runs', owner: { seat: worker, basis: 'branch' }, coordinator: 'TC' },
        { pr: 702, head: 'b'.repeat(40), cls: 'pregate-red', title: 'broken tsc', fix: 'fix tsc and push', owner: { seat: worker, basis: 'branch' }, coordinator: 'TC' },
      ];
      reconcileIncidents({
        stateRoot: dir,
        policy,
        now: atMin(0),
        refusals,
        openPrs: new Map([[701, 'a'.repeat(40)], [702, 'b'.repeat(40)]]),
        stillBlocked: new Set([701, 702]),
        post: (to, _body, opts) => { sent.push({ to, opts }); },
      });

      const reviewMail = sent.find((m) => m.opts.correlationId === 'pr-701-review-required');
      const redMail = sent.find((m) => m.opts.correlationId === 'pr-702-pregate-red');
      expect(reviewMail?.opts.kind).toBe('event');
      expect(reviewMail?.opts.threadRef).toBe('incident:pr-701-review-required');
      expect(redMail?.opts.kind).toBe('request');
      expect(redMail?.opts.threadRef).toBe('incident:pr-702-pregate-red');
      expect(redMail?.opts.deadlineAt).toBe(atMin(120).toISOString());

      // After 120m clock expires on pr-702-pregate-red, escalation stays kind=request with same threadRef
      reconcileIncidents({
        stateRoot: dir,
        policy,
        now: atMin(121),
        refusals,
        openPrs: new Map([[701, 'a'.repeat(40)], [702, 'b'.repeat(40)]]),
        stillBlocked: new Set([701, 702]),
        post: (to, _body, opts) => { sent.push({ to, opts }); },
      });
      const escalatedRed = sent.find((m) => m.to === 'TC' && m.opts.correlationId === 'pr-702-pregate-red');
      expect(escalatedRed?.opts.kind).toBe('request');
      expect(escalatedRed?.opts.threadRef).toBe('incident:pr-702-pregate-red');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
