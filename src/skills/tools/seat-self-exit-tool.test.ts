// SEAT-SELF-EXIT-TOOL (0.4.6 P1) — end-to-end verification:
//   1. Single SeatSelfExit tool call verifies HANDOFF closing line + OP decision mail (real MsgStore),
//      arms the canonical turn-boundary seat-stop door (createSeatControl + createSeatStopDriver),
//      blocks queued-mail turns from jumping ahead, checkpoints, and exits cleanly at turn end.
//   2. Next TUI child↔parent IPC round-trip (createReplSelfExitTool -> replyToSelfExitCall -> requestSeatStop)
//      with verified human approval evidence.
//   3. Fail-closed guards: missing/symlink HANDOFF, missing requested marker, non-OP mail, wrong recipient,
//      missing human evidence, force mode refusal, and headless harness child refusal (0 stop calls).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { createSeatControl } from '../../seat/seat-control.js';
import { createSeatStopDriver, setSeatStopHandler } from '../../tui/seat-stop-port.js';
import {
  NEXT_TUI_SELF_EXIT_IPC_ENV,
  createReplSelfExitTool,
  isSelfExitCallMessage,
  replyToSelfExitCall,
  type SelfExitIpcProcess,
} from '../../tui-client/next-self-exit.js';
import {
  SEAT_SELF_EXIT_TOOL_NAME,
  buildSeatSelfExitTool,
  dispatchSeatSelfExit,
} from './seat-self-exit-tool.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'seat-self-exit-'));
  roots.push(root);
  const handoffPath = join(root, 'HANDOFF.md');
  writeFileSync(handoffPath, [
    '# HANDOFF — Synthetic Seat Migration',
    '- Active worktrees clean, evidence saved.',
    '## 마감: 모든 작업 인수인계 완료 · 정상 종료 준비됨',
  ].join('\n'));
  const dbPath = join(root, 'messages.db');
  const store = new MsgStore(dbPath);
  const opMail = store.post({
    from: 'OP',
    to: 'SYNTH-SEAT',
    kind: 'decision',
    refs: ['seat-self-exit:approved:SYNTH-SEAT'],
    body: '이관 마감 결정: HANDOFF 마감 확인 후 SeatSelfExit 로 정상 종료하라.',
  });
  const humanMail = store.post({ from: 'human', to: 'SYNTH-SEAT', kind: 'decision', refs: ['seat-self-exit:approved:SYNTH-SEAT'], body: 'Approve graceful exit.' });
  const peerMail = store.post({
    from: 'SYNTH-PEER',
    to: 'SYNTH-SEAT',
    kind: 'coord',
    body: '일반 동료 우편 — 종료 권한 없음',
  });
  const crownMail = store.post({
    from: 'SYNTH-COORD',
    to: 'SYNTH-SEAT',
    kind: 'decision',
    crownDirective: 'crown-dir-1',
    body: '위임 결정: 정상 종료 승인',
  });
  store.close();
  return { root, handoffPath, dbPath, opMailId: opMail.id, humanMailId: humanMail.id, peerMailId: peerMail.id, crownMailId: crownMail.id };
}

describe('SEAT-SELF-EXIT-TOOL', () => {
  test('one tool call verifies HANDOFF closing line + OP decision mail, arms turn-boundary exit, blocks queue flood, and checkpoints cleanly', async () => {
    const f = makeFixture();
    let busy = true;
    const events: string[] = [];
    const control = createSeatControl({
      checkpoint: async (mode) => { events.push(`checkpoint:${mode}`); },
      exit: () => { events.push('exit'); },
      migrate: (sid) => { events.push(`migrate:${sid}`); },
      abort: () => { events.push('abort'); },
    });
    const driver = createSeatStopDriver({ control, busy: () => busy });
    const unregister = setSeatStopHandler((req) => driver.request(req, 'sess-synth-1'));
    const turnLife: Array<{ event: string; data: Record<string, unknown> }> = [];

    try {
      const res = await dispatchSeatSelfExit(
        {
          handoffPath: f.handoffPath,
          approvalType: 'op-mail',
          opMailId: f.opMailId,
          seat: 'SYNTH-SEAT',
          reason: 'migration drain',
        },
        {
          seat: 'SYNTH-SEAT',
          openStore: () => new MsgStore(f.dbPath),
          turnLifeLog: (event, data) => { turnLife.push({ event, data }); },
          id: () => 'fixed-1',
        },
      );

      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error('expected ok');
      expect(res).toMatchObject({
        ok: true,
        status: 'waiting',
        requestId: 'self-exit-fixed-1',
        mode: 'quit',
        handoffPath: f.handoffPath,
        authority: { ok: true, kind: 'op-mail', opMailId: f.opMailId, from: 'OP', to: 'SYNTH-SEAT' },
      });
      expect(res.closingLine).toBe('## HANDOFF COMPLETE: seat=SYNTH-SEAT authority=op-mail:#1 request=self-exit-fixed-1');
      expect(res.handoffSha256).toMatch(/^[a-f0-9]{64}$/);
      // Still mid-turn: checkpoint/exit have NOT interrupted the active turn.
      expect(events).toEqual([]);
      expect(turnLife).toContainEqual(expect.objectContaining({
        event: 'turn-life:seat-self-exit',
        data: expect.objectContaining({
          source: 'seat-self-exit-tool',
          requestId: 'self-exit-fixed-1',
          mode: 'quit',
          result: 'waiting',
          approvalType: 'op-mail',
          opMailId: f.opMailId,
          handoffSha256: res.handoffSha256,
        }),
      }));

      // Turn boundary reached: stop door blocks any new queued turn, checkpoints, and exits cleanly.
      busy = false;
      await driver.turnEnded();
      expect(driver.allowsNewTurn()).toBe(false);
      expect(events).toEqual(['checkpoint:quit', 'exit']);
    } finally {
      unregister();
    }
  });

  test('Next TUI child↔parent IPC round-trip works with verified human approval and rejects unverified delegation', async () => {
    const f = makeFixture();
    const stopCalls: Array<{ requestId: string; mode: string }> = [];
    const unregister = setSeatStopHandler(async (req) => {
      stopCalls.push({ requestId: req.requestId, mode: req.mode });
      return 'waiting';
    });

    try {
      const listeners = new Set<(m: unknown) => void>();
      const proc: SelfExitIpcProcess = {
        send: (msg) => {
          if (isSelfExitCallMessage(msg)) {
            void replyToSelfExitCall(msg, (reply) => { for (const l of listeners) l(reply); }, { env: {}, seat: 'SYNTH-SEAT', openStore: () => new MsgStore(f.dbPath) });
          }
          return true;
        },
        on: (_e, l) => { listeners.add(l); },
        off: (_e, l) => { listeners.delete(l); },
      };

      const replTool = createReplSelfExitTool(proc, { [NEXT_TUI_SELF_EXIT_IPC_ENV]: '1' });
      expect(replTool).not.toBeNull();
      expect(replTool!.spec).toEqual(buildSeatSelfExitTool());
      expect(replTool!.spec.name).toBe(SEAT_SELF_EXIT_TOOL_NAME);

      const output = await replTool!.dispatch({
        handoffPath: f.handoffPath,
        approvalType: 'human',
        approvalEvidence: String(f.humanMailId),
        reason: 'session wrap-up',
      });
      expect(output).toContain('SeatSelfExit armed (waiting)');
      expect(output).toContain(`authority=human(mail:#${f.humanMailId})`);
      expect(stopCalls).toHaveLength(1);
      expect(stopCalls[0]!.mode).toBe('quit');

      // An unverified crown directive is not authority.
      const crownRes = await dispatchSeatSelfExit(
        {
          handoffPath: f.handoffPath,
          approvalType: 'op-mail',
          opMailId: f.crownMailId,
          seat: 'SYNTH-SEAT',
          reason: 'crown-delegated shutdown',
        },
        { env: {}, seat: 'SYNTH-SEAT', openStore: () => new MsgStore(f.dbPath) },
      );
      expect(crownRes).toMatchObject({ ok: false, code: 'op-mail-unverified' });
      expect(stopCalls).toHaveLength(1);
    } finally {
      unregister();
    }
  });

  test('fails closed with 0 stop calls when HANDOFF closing line, authority, mode, or harness boundary fails', async () => {
    const f = makeFixture();
    const unclosedPath = join(f.root, 'HANDOFF-unclosed.md');
    writeFileSync(unclosedPath, '# Work in progress\n- Still editing files.\n');
    const linkPath = join(f.root, 'HANDOFF-link.md');
    symlinkSync(f.handoffPath, linkPath);

    let stopCalls = 0;
    const requestStop = async () => { stopCalls++; return 'waiting' as const; };
    const openStore = () => new MsgStore(f.dbPath);

    // 1. Missing HANDOFF file
    const missing = await dispatchSeatSelfExit(
      { handoffPath: join(f.root, 'NO-SUCH-HANDOFF.md'), approvalType: 'human', approvalEvidence: String(f.humanMailId), reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(missing).toMatchObject({ ok: false, code: 'handoff-write-failed' });

    // 2. Symlink HANDOFF refused
    const symlinked = await dispatchSeatSelfExit(
      { handoffPath: linkPath, approvalType: 'human', approvalEvidence: String(f.humanMailId), reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(symlinked).toMatchObject({ ok: false, code: 'handoff-write-failed' });

    // 3. Explicitly requested prior closing marker is absent
    const unclosed = await dispatchSeatSelfExit(
      { handoffPath: unclosedPath, closingMarker: 'HANDOFF COMPLETE', approvalType: 'human', approvalEvidence: String(f.humanMailId), reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(unclosed).toMatchObject({ ok: false, code: 'handoff-closing-missing' });

    // 4. Non-OP / non-crown mail refused
    const nonOp = await dispatchSeatSelfExit(
      { handoffPath: f.handoffPath, approvalType: 'op-mail', opMailId: f.peerMailId, seat: 'SYNTH-SEAT', reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(nonOp).toMatchObject({ ok: false, code: 'op-mail-unverified' });

    // 5. Wrong seat recipient refused
    const wrongSeat = await dispatchSeatSelfExit(
      { handoffPath: f.handoffPath, approvalType: 'op-mail', opMailId: f.opMailId, seat: 'OTHER-SEAT', reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(wrongSeat).toMatchObject({ ok: false, code: 'seat-unverified' });

    // 6. Missing human approval evidence refused
    const noHuman = await dispatchSeatSelfExit(
      { handoffPath: f.handoffPath, approvalType: 'human', approvalEvidence: '   ', reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(noHuman).toMatchObject({ ok: false, code: 'human-approval-missing' });

    // 7. Force mode refused
    const forceMode = await dispatchSeatSelfExit(
      { handoffPath: f.handoffPath, approvalType: 'human', approvalEvidence: 'approved', mode: 'force', reason: 'exit' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop, openStore },
    );
    expect(forceMode).toMatchObject({ ok: false, code: 'invalid-mode' });

    // 8. Headless harness child refused (both direct dispatch and IPC factory)
    const harnessDirect = await dispatchSeatSelfExit(
      { handoffPath: f.handoffPath, approvalType: 'human', approvalEvidence: 'approved', reason: 'exit' },
      { requestStop, openStore, env: { ELANOUS_HARNESS_ROLE: 'executor' } },
    );
    expect(harnessDirect).toMatchObject({ ok: false, code: 'harness-child-forbidden' });
    expect(createReplSelfExitTool({ send: () => true, on: () => {}, off: () => {} }, {
      [NEXT_TUI_SELF_EXIT_IPC_ENV]: '1',
      ELANOUS_HARNESS_ROLE: 'executor',
    })).toBeNull();

    expect(stopCalls).toBe(0);
  });
});
