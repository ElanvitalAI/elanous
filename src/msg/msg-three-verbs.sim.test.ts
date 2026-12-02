// E4 simulation for MSG-THREE-VERBS (0.4.7 P1 · RFC-ONE-RUNTIME):
// (1) `msg_messages.verb` persists `ask | propose | decide | fact` with full read compatibility for legacy `kind × intent`.
// (2) Wake policy: `fact` wakes = 0, `decide` wakes = 0, closed/other-seat wakes = 0; ONLY open `ask` / `propose` addressed to seat wake.
// (3) Overdue open `ask` (`deadlineAt < now`) escalates exactly 1 step up the ladder (`parentOf`).
// (4) Visible top-level `eln msg` subcommands count <= 10 while hidden legacy subcommands stay registered.
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  effectiveMsgVerb,
  evaluateAskEscalations,
  MSG_PUBLIC_SUBCOMMANDS,
  MsgStore,
  shouldWakeForVerb,
  validateMessageEnvelope,
  verbFromKindIntent,
} from './msg-store.js';
import { registerMsgCommands } from '../cli/msg-cli.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MSG-THREE-VERBS', () => {
  test('persists verb column in msg_messages and reads legacy kind x intent rows compatibly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'msg-three-verbs-'));
    tempDirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const mAsk = store.post({ from: 'DSP', to: 'HAND-AGY-3', verb: 'ask', body: 'Please verify PR #123', deadlineAt: '2026-12-02T05:00:00.000Z' });
      const mPropose = store.post({ from: 'HAND-AGY-3', to: 'TC', verb: 'propose', body: 'Propose splitting module A' });
      const mDecide = store.post({ from: 'OP', to: 'TC', verb: 'decide', body: 'Approved split plan' });
      const mFact = store.post({ from: 'HAND-AGY-3', to: 'DSP', verb: 'fact', body: 'PR #123 pregate green' });

      expect(mAsk.verb).toBe('ask');
      expect(mAsk.intent).toBe('request');
      expect(mPropose.verb).toBe('propose');
      expect(mPropose.intent).toBe('request');
      expect(mDecide.verb).toBe('decide');
      expect(mDecide.intent).toBe('decision');
      expect(mFact.verb).toBe('fact');
      expect(mFact.intent).toBe('info');

      // Legacy rows written without explicit `verb` (simulating pre-migration NULL column) map cleanly via kind × intent.
      store.db.query("INSERT INTO msg_messages(sender, recipient, body, kind, intent, created_at, needs_ack, schema_version, verb) VALUES ('OP', 'TC', 'legacy req', 'request', 'request', '2026-12-02T01:00:00.000Z', 1, 2, NULL)").run();
      store.db.query("INSERT INTO msg_messages(sender, recipient, body, kind, intent, created_at, needs_ack, schema_version, verb) VALUES ('OP', 'TC', 'legacy prop', 'proposal', 'request', '2026-12-02T01:01:00.000Z', 1, 2, NULL)").run();
      store.db.query("INSERT INTO msg_messages(sender, recipient, body, kind, intent, created_at, needs_ack, schema_version, verb) VALUES ('OP', 'TC', 'legacy dec', 'decision', 'decision', '2026-12-02T01:02:00.000Z', 1, 2, NULL)").run();
      store.db.query("INSERT INTO msg_messages(sender, recipient, body, kind, intent, created_at, needs_ack, schema_version, verb) VALUES ('HAND-AGY-3', 'TC', 'legacy report', 'report', 'info', '2026-12-02T01:03:00.000Z', 0, 2, NULL)").run();

      const tcInbox = store.list('TC', 0, 20);
      const byBody = new Map(tcInbox.map((m) => [m.body, effectiveMsgVerb(m)]));
      expect(byBody.get('legacy req')).toBe('ask');
      expect(byBody.get('legacy prop')).toBe('propose');
      expect(byBody.get('legacy dec')).toBe('decide');
      expect(byBody.get('legacy report')).toBe('fact');

      // Fail-closed validation rejects unknown verb strings.
      expect(() => validateMessageEnvelope({ from: 'OP', to: 'TC', body: 'bad verb', verb: 'shout' as never }))
        .toThrow('verb must be one of ask, propose, decide, fact');
      expect(verbFromKindIntent({ kind: 'question' })).toBe('ask');
    } finally {
      store.close();
    }
  });

  test('simulation: fact wakes = 0, only open ask/propose addressed to seat wake, and overdue ask escalates 1 ladder step', () => {
    const ladder: Record<string, string | null> = {
      'HAND-AGY-3': 'DSP',
      DSP: 'TC',
      TC: 'OP',
      OP: null,
    };
    const parentOf = (seat: string): string | null => ladder[seat.toUpperCase()] ?? null;

    const traffic = [
      // 10 fact mails -> must produce 0 wakes
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: idx + 1,
        from: 'HAND-AGY-3',
        to: 'DSP',
        verb: 'fact' as const,
        open: true,
        deadlineAt: '2026-12-02T01:00:00.000Z',
      })),
      // 2 decide mails -> 0 wakes, 0 escalations
      { id: 11, from: 'OP', to: 'DSP', verb: 'decide' as const, open: true, deadlineAt: '2026-12-02T01:00:00.000Z' },
      // Closed ask -> 0 wakes, 0 escalations
      { id: 12, from: 'OP', to: 'DSP', verb: 'ask' as const, open: false, deadlineAt: '2026-12-02T01:00:00.000Z' },
      // Open ask to another seat -> 0 wakes for DSP, overdue escalates 1 step (HAND-AGY-3 -> DSP)
      { id: 13, from: 'TC', to: 'HAND-AGY-3', verb: 'ask' as const, open: true, deadlineAt: '2026-12-02T01:30:00.000Z' },
      // Open overdue ask to DSP -> wakes DSP AND escalates 1 step (DSP -> TC)
      { id: 14, from: 'HAND-AGY-3', to: 'DSP', verb: 'ask' as const, open: true, deadlineAt: '2026-12-02T01:45:00.000Z' },
      // Open propose to DSP (not yet overdue) -> wakes DSP, 0 escalations
      { id: 15, from: 'HAND-AGY-3', to: 'DSP', verb: 'propose' as const, open: true, deadlineAt: '2026-12-02T03:00:00.000Z' },
    ];

    const factWakes = traffic.filter((m) => m.verb === 'fact' && shouldWakeForVerb({ ...m, recipientSeat: 'DSP' }));
    expect(factWakes).toEqual([]);

    const dspWakes = traffic.filter((m) => shouldWakeForVerb({ ...m, recipientSeat: 'DSP' })).map((m) => m.id);
    expect(dspWakes).toEqual([14, 15]);

    const nowMs = Date.parse('2026-12-02T02:00:00.000Z');
    const esc = evaluateAskEscalations(traffic, { nowMs, parentOf });
    expect(esc.escalations.map((e) => [e.messageId, e.originalTo, e.escalatedTo, e.verb])).toEqual([
      [13, 'HAND-AGY-3', 'DSP', 'ask'],
      [14, 'DSP', 'TC', 'ask'],
    ]);
    expect(esc.wakeRecipients).toEqual(['DSP', 'TC']);
  });

  test('visible top-level eln msg subcommands stay <= 10 while legacy subcommands remain callable', () => {
    const program = new Command();
    registerMsgCommands(program);
    const msgCmd = program.commands.find((c) => c.name() === 'msg')!;
    const visible = msgCmd.commands.filter((c) => !(c as unknown as { _hidden?: boolean })._hidden).map((c) => c.name()).sort();
    expect(visible).toEqual([...MSG_PUBLIC_SUBCOMMANDS].sort());
    expect(visible).toHaveLength(10);
    // Hidden legacy commands remain registered for backwards compatibility
    const allNames = msgCmd.commands.map((c) => c.name());
    expect(allNames).toContain('mirror');
    expect(allNames).toContain('serve');
    expect(allNames).toContain('hook');
  });
});
