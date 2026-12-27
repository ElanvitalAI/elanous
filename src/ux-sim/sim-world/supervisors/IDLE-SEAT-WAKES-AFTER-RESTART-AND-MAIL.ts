// Real CLI entry, real PTYs, isolated coordinator policy and post office; only the brain is fake.
// The source tree is hard-linked read-only into the universe; only the policy file is replaced there.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { mockSeatPtySequence, type SeatPtySequenceEvidence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fixture } from './DIR-WAKE-REAL-TUI-ENTRY.js';

const seat = 'SIM-OP';
const wakeText = 'SC985_WAKE_EXACT';
const mailText = 'SC985_MAIL_EXACT';
const waitMs = 4_000;
const scenario: SimWorldScenario = {
  id: 'IDLE-SEAT-WAKES-AFTER-RESTART-AND-MAIL', title: 'the shipped TUI restores a coordinator wake and starts idle mail',
  async run(ctx) {
    let stage = 'fixture';
    let treeBase: string | undefined;
    try {
      treeBase = mkdtempSync(join(tmpdir(), 'dir-wake-real-tui-tree-'));
      const base = ctx.universeRoot, tree = fixture(treeBase), root = join(base, 'seats', seat), home = join(base, 'home');
      const state = join(base, 'seat-state'), wakeFile = join(state, seat, 'wakeups.json');
      const ownerCapture = join(base, 'owner.jsonl'), restartedCapture = join(base, 'restarted.jsonl'), passiveCapture = join(base, 'passive.jsonl');
      mkdirSync(join(root, 'msg'), { recursive: true });
      mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
      mkdirSync(join(state, seat), { recursive: true });
      writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      const userRows = (file: string) => !existsSync(file) ? [] : readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
        const row = JSON.parse(line) as { messages?: { role?: string; content?: unknown }[] };
        return JSON.stringify(row.messages?.filter(m => m.role === 'user').at(-1)?.content ?? '');
      });
      const wakeRows = () => userRows(restartedCapture).filter(s => s.includes(wakeText));
      const opts = (capture: string) => ({
        executable: process.execPath, args: [join(tree, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root, rows: 30, cols: 110, exitTimeoutMs: 15_000,
        env: { HOME: home, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
          ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SC985_OK', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture,
          ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'SC1003_SCHEDULE', name: 'ScheduleWakeup', args: { delaySeconds: 60, reason: wakeText } }),
          ELANOUS_TUI_GOAL_CONTINUE: '0', ELANOUS_SEAT_STATE: state },
        ready: { label: 'boot', until: (s: string) => s.includes('○ idle') || (capture === restartedCapture && wakeRows().length > 0), timeoutMs: 60_000 },
      });
      let due = 0, saved = '', passiveDone = false, passiveError: unknown, passive: SeatPtySequenceEvidence | undefined;
      stage = 'saving';
      const first = await mockSeatPtySequence({ ...opts(ownerCapture), steps: [
        { label: 'brain schedules wake', text: 'SC1003_SCHEDULE', timeoutMs: 30_000, until: (screen: string) => screen.includes('SC985_OK') },
        { label: 'passive stays idle', timeoutMs: 45_000, until: () => {
        if (!due) {
          saved = existsSync(wakeFile) ? readFileSync(wakeFile, 'utf8') : '';
          let entries: { reason?: string; dueAt?: number }[] = [];
          try { entries = JSON.parse(saved); } catch { /* reported below */ }
          const matching = Array.isArray(entries) ? entries.filter(e => e.reason === wakeText && typeof e.dueAt === 'number') : [];
          if (matching.length !== 1) throw new Error(`saved wake expected 1 ${wakeText} entry; observed ${matching.length} entries (file=${saved || 'missing'}).`);
          due = matching[0]!.dueAt!;
          if (due <= Date.now()) throw new Error(`saved wake expected a future due time; observed ${due} at ${Date.now()}.`);
          stage = 'passive';
          let until = 0;
          void mockSeatPtySequence({ ...opts(passiveCapture), ready: { label: 'passive boot', until: (s: string) => s.includes('PASSIVE'), timeoutMs: 30_000 },
            steps: [{ label: 'passive watch', timeoutMs: 15_000, until: () => { until ||= Date.now() + waitMs; return Date.now() >= until; } }] })
            .then(r => { passive = r; passiveDone = true; }, e => { passiveError = e; passiveDone = true; });
        }
        return passiveDone;
      } }] });
      if (passiveError) throw passiveError;
      const passiveCount = userRows(passiveCapture).length;
      const unchanged = existsSync(wakeFile) && readFileSync(wakeFile, 'utf8') === saved;
      if (!passive || passive.exitCode !== 0 || passiveCount !== 0 || !unchanged || first.exitCode !== 0)
        return simWorldFailure(`passive seat expected 0 turns and unchanged wake file; observed ${passiveCount} turns, unchanged=${unchanged}, exits=${first.exitCode}/${passive?.exitCode}.`);
      // Keep the session down past the due time: restoring an overdue wake must fire once.
      await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now() + 1_000)));
      stage = 'restart wake';
      let observedAt = 0, mailId = 0, mailPosted = false, wakeWatch = 0, mailWatch = 0;
      const secondInputs: string[] = [];
      const second = await mockSeatPtySequence({ ...opts(restartedCapture), onStepInput: label => secondInputs.push(label), steps: [
        { label: 'wake delivered', timeoutMs: 25_000, until: () => { if (wakeRows().length) { observedAt ||= Date.now(); return true; } return false; } },
        { label: 'no duplicate wake', timeoutMs: 10_000, until: () => { wakeWatch ||= Date.now() + waitMs; return Date.now() >= wakeWatch; } },
        { label: 'post idle mail', timeoutMs: 20_000, until: (screen: string) => { if (!screen.includes('✻ Worked for') || !screen.includes('❯ ')) return false; if (!mailPosted) { const store = new MsgStore(join(root, 'msg', 'messages.db')); try { mailId = store.post({ from: 'TC', to: seat, body: mailText, intent: 'request' }).id; } finally { store.close(); } mailPosted = true; } return true; } },
        { label: 'mail delivered', timeoutMs: 30_000, until: () => userRows(restartedCapture).some(s => s.includes(mailText) && s.includes(`msg:${mailId}`)) },
        { label: 'no duplicate mail', timeoutMs: 10_000, until: () => { mailWatch ||= Date.now() + waitMs; return Date.now() >= mailWatch; } },
      ] });
      const inputFrames = second.frames.filter(frame => frame.input.length > 0);
      if (secondInputs.length !== 0 || inputFrames.length !== 0) return simWorldFailure(`idle mail expected 0 key inputs in the second session; observed ${secondInputs.length} submissions and ${inputFrames.length} input frames.`);
      const wakes = wakeRows().length, mail = userRows(restartedCapture).filter(s => s.includes(mailText) && s.includes(`msg:${mailId}`)).length;
      ctx.recorder.event('real-tui-wake-mail', { due, observedAt, wakes, mailId, mail, passiveCount, unchanged, exits: [first.exitCode, passive.exitCode, second.exitCode] });
      if (wakes !== 1 || observedAt < due) return simWorldFailure(`restart wake expected 1 turn at or after ${due}; observed turns=${wakes}, time=${observedAt}.`);
      if (mail !== 1 || second.exitCode !== 0) return simWorldFailure(`idle mail expected 1 turn carrying msg:${mailId}; observed ${mail} turns and exit ${second.exitCode}.`);
      return { ok: true };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      if (detail.startsWith('saved wake expected')) return simWorldFailure(detail);
      if (detail.includes('«wake delivered»')) return simWorldFailure(`restart wake expected 1 turn after its due time; observed 0 turns before timeout.\n${detail}`);
      if (detail.includes('«post idle mail»')) return simWorldFailure(`mail precondition expected a completed turn and idle input; observed no matching screen before timeout.\n${detail}`);
      if (detail.includes('«mail delivered»')) return simWorldFailure(`idle mail expected 1 turn carrying its msgId; observed 0 matching turns before timeout.\n${detail}`);
      return simWorldFailure(`${stage} expected successful real TUI observation; observed ${detail.split('\n')[0]}.\n${detail}`);
    } finally {
      if (treeBase) rmSync(treeBase, { recursive: true, force: true });
    }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
