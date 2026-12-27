// Real CLI entry, real PTYs, isolated coordinator policy and post office; only the brain is fake.
// The source tree is hard-linked read-only into the universe; only the policy file is replaced there.
import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { mockSeatPtySequence, type SeatPtySequenceEvidence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = resolve(import.meta.dir, '../../../..');
const seat = 'SIM-OP';
const wakeText = 'SC985_WAKE_EXACT';
const mailText = 'SC985_MAIL_EXACT';
const waitMs = 4_000;
function linkTree(from: string, to: string): void {
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) { symlinkSync(readlinkSync(from), to); return; }
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) linkTree(join(from, name), join(to, name));
    return;
  }
  try { linkSync(from, to); } catch { copyFileSync(from, to); }
}
export function fixture(base: string): string {
  const tree = join(base, 'tree');
  mkdirSync(tree, { recursive: true });
  for (const part of ['src', 'bin', 'graphs']) linkTree(join(source, part), join(tree, part));
  for (const name of readdirSync(source)) {
    // Runtime test universes can contain this fixture; linking them back creates cycles and scans their synthetic files as repo content.
    if (name === '.git' || name === '.elanous-test' || existsSync(join(tree, name))) continue;
    symlinkSync(join(source, name), join(tree, name));
  }
  const policy = join(tree, 'graphs/policies/seat-roles.yaml');
  const original = readFileSync(policy, 'utf8');
  if (!original.includes('seats:\n')) throw new Error('expected roles policy with seats mapping; observed no seats mapping');
  unlinkSync(policy);
  writeFileSync(policy, original.replace('seats:\n', 'seats:\n  SIM-OP:\n    kind: coordinator\n    pool: false\n'));
  return tree;
}

const scenario: SimWorldScenario = {
  id: 'DIR-WAKE-REAL-TUI-ENTRY', title: 'the shipped TUI restores a coordinator wake and starts idle mail',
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
      const opts = (capture: string, trigger = 'SC1003_SCHEDULE', reason = wakeText) => ({
        executable: process.execPath, args: [join(tree, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root, rows: 30, cols: 110, exitTimeoutMs: 15_000,
        env: { HOME: home, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
          ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SC985_OK', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture,
          ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: trigger, name: 'ScheduleWakeup', args: { delaySeconds: 60, reason } }),
          ELANOUS_TUI_GOAL_CONTINUE: '0', ELANOUS_SEAT_STATE: state },
        ready: { label: 'boot', until: (s: string) => s.includes('○ idle'), timeoutMs: 60_000 },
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
          void mockSeatPtySequence({ ...opts(passiveCapture, 'SC_PASSIVE_SCHEDULE', 'SC_PASSIVE_WAKE'), ready: { label: 'passive boot', until: (s: string) => s.includes('PASSIVE'), timeoutMs: 30_000 },
            steps: [
              { label: 'passive schedules its own wake', text: 'SC_PASSIVE_SCHEDULE', timeoutMs: 30_000, until: (screen: string) => screen.includes('SC985_OK') },
              { label: 'passive watch', timeoutMs: 15_000, until: () => { until ||= Date.now() + waitMs; return Date.now() >= until; } },
            ] })
            .then(r => { passive = r; passiveDone = true; }, e => { passiveError = e; passiveDone = true; });
        }
        return passiveDone;
      } }] });
      if (passiveError) throw passiveError;
      const passiveRows = userRows(passiveCapture);
      const passiveCount = passiveRows.filter(row => row.includes(wakeText)).length;
      const unchanged = existsSync(wakeFile) && readFileSync(wakeFile, 'utf8') === saved;
      const toolResults = existsSync(passiveCapture) ? readFileSync(passiveCapture, 'utf8').split('\n').filter(Boolean).flatMap(line => {
        const row = JSON.parse(line) as { messages?: { content?: unknown }[] };
        return (row.messages ?? []).flatMap(message => Array.isArray(message.content) ? message.content : [])
          .filter((block: { type?: string }) => block.type === 'tool_result')
          .flatMap((block: { content?: string }) => { try { return [JSON.parse(block.content ?? '')]; } catch { return []; } });
      }) : [];
      const scheduled = toolResults.find(result => result.scheduled?.reason === 'SC_PASSIVE_WAKE');
      const passiveSchedule = { id: scheduled?.scheduled?.id, saved: scheduled?.saved };
      if (!passive || passive.exitCode !== 0 || passiveCount !== 0 || !unchanged || first.exitCode !== 0 || passiveSchedule.id !== 'w1' || passiveSchedule.saved !== false)
        return simWorldFailure(`passive seat expected own wake {id:w1,saved:false}, 0 owner wake turns and unchanged wake file; observed ${JSON.stringify(passiveSchedule)}, owner wakes=${passiveCount}, unchanged=${unchanged}, exits=${first.exitCode}/${passive?.exitCode}.`);
      stage = 'restart wake';
      let early = -1, observedAt = 0, mailId = 0, mailPosted = false, wakeWatch = 0, mailWatch = 0;
      const secondInputs: string[] = [];
      const second = await mockSeatPtySequence({ ...opts(restartedCapture), onStepInput: label => secondInputs.push(label), steps: [
        { label: 'wake not early', timeoutMs: 70_000, until: () => { if (Date.now() >= due - 2_000) { early = wakeRows().length; return true; } return false; } },
        { label: 'wake delivered', timeoutMs: 25_000, until: () => { if (wakeRows().length) { observedAt ||= Date.now(); return true; } return false; } },
        { label: 'no duplicate wake', timeoutMs: 10_000, until: () => { wakeWatch ||= Date.now() + waitMs; return Date.now() >= wakeWatch; } },
        { label: 'post idle mail', timeoutMs: 20_000, until: (screen: string) => { if (!screen.includes('✻ Worked for') || !screen.includes('❯ ')) return false; if (!mailPosted) { const store = new MsgStore(join(root, 'msg', 'messages.db')); try { mailId = store.post({ from: 'TC', to: seat, body: mailText, intent: 'request' }).id; } finally { store.close(); } mailPosted = true; } return true; } },
        { label: 'mail delivered', timeoutMs: 30_000, until: () => userRows(restartedCapture).some(s => s.includes(mailText) && s.includes(`msg:${mailId}`)) },
        { label: 'no duplicate mail', timeoutMs: 10_000, until: () => { mailWatch ||= Date.now() + waitMs; return Date.now() >= mailWatch; } },
      ] });
      const inputFrames = second.frames.filter(frame => frame.input.length > 0);
      if (secondInputs.length !== 0 || inputFrames.length !== 0) return simWorldFailure(`idle mail expected 0 key inputs in the second session; observed ${secondInputs.length} submissions and ${inputFrames.length} input frames.`);
      const wakes = wakeRows().length, mail = userRows(restartedCapture).filter(s => s.includes(mailText) && s.includes(`msg:${mailId}`)).length;
      ctx.recorder.event('real-tui-wake-mail', { due, observedAt, early, wakes, mailId, mail, passiveCount, unchanged, exits: [first.exitCode, passive.exitCode, second.exitCode] });
      if (early !== 0 || wakes !== 1 || observedAt < due) return simWorldFailure(`restart wake expected 0 early and 1 at or after ${due}; observed early=${early}, turns=${wakes}, time=${observedAt}.`);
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
