// SC-2717: both cases drive the shipped terminal entry, never the wake factory.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { fixture, simWorldScenarios as realEntry } from './DIR-WAKE-REAL-TUI-ENTRY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const seat = 'SIM-OP';
const reason = 'SC2717_CANCELLED_WAKE';

type Entry = { reason?: string; dueAt?: number };

async function cancelled(universe: string): Promise<string | null> {
  const treeBase = mkdtempSync(join(tmpdir(), 'sc2717-tree-'));
  const base = join(universe, 'cancelled-case');
  const root = join(base, 'seats', seat), home = join(base, 'home'), state = join(base, 'seat-state');
  const file = join(state, seat, 'wakeups.json'), capture = join(base, 'restart.jsonl');
  let due = 0, savedCount = 0, afterCancel = -1, restarted = -1, exit: number | null = null;
  try {
    const tree = fixture(treeBase);
    mkdirSync(join(root, 'msg'), { recursive: true });
    mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
    mkdirSync(join(state, seat), { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const entries = (): Entry[] => {
      if (!existsSync(file)) return [];
      const rows: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(rows) ? rows : [];
    };
    const opts = (output: string) => ({
      executable: process.execPath, args: [join(tree, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 30, cols: 110, exitTimeoutMs: 15_000,
      env: { HOME: home, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
        ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SC2717_OK', ELANOUS_TEST_FAKE_LLM_CAPTURE: output,
        ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify([
          { when: 'SC2717_SCHEDULE', name: 'ScheduleWakeup', args: { delaySeconds: 60, reason } },
          { when: 'SC2717_CANCEL', name: 'ScheduleWakeup', args: { action: 'cancel-all' } },
        ]),
        ELANOUS_TUI_GOAL_CONTINUE: '0', ELANOUS_SEAT_STATE: state },
      ready: { label: 'boot', until: (screen: string) => screen.includes('○ idle'), timeoutMs: 60_000 },
    });
    let cancelWait = 0;
    const first = await mockSeatPtySequence({ ...opts(join(base, 'first.jsonl')), steps: [
      { label: 'schedule', text: 'SC2717_SCHEDULE', timeoutMs: 30_000, until: () => {
        const rows = entries().filter(e => e.reason === reason && typeof e.dueAt === 'number');
        savedCount = rows.length;
        if (rows.length !== 1) return false;
        due = rows[0]!.dueAt!;
        return true;
      } },
      { label: 'cancel', text: 'SC2717_CANCEL', timeoutMs: 30_000, until: screen => {
        cancelWait ||= Date.now() + 4_000;
        if (!screen.includes('SC2717_OK') || Date.now() < cancelWait) return false;
        afterCancel = entries().filter(e => e.reason === reason).length;
        return true;
      } },
    ] });
    if (first.exitCode !== 0 || due <= Date.now()) return `E1 expected one future wake scheduled and cancelled before restart; observed saved=${savedCount}, remaining=${afterCancel}, due=${due}, exit=${first.exitCode}.`;
    const second = await mockSeatPtySequence({ ...opts(capture), steps: [
      { label: 'observe past cancelled due time', timeoutMs: 90_000, until: () => Date.now() >= due + 4_000 },
    ] });
    exit = second.exitCode;
    const rows = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { messages?: { role?: string; content?: unknown }[] }) : [];
    restarted = rows.filter(row => JSON.stringify(row.messages?.filter(m => m.role === 'user').at(-1)?.content ?? '').includes(reason)).length;
    if (savedCount !== 1 || afterCancel !== 0 || restarted !== 0 || exit !== 0) return `E1 expected one saved wake, zero after cancellation and zero restart turns; observed saved=${savedCount}, remaining=${afterCancel}, turns=${restarted}, exit=${exit}.`;
    return null;
  } catch (error) {
    return `E1 expected one saved wake, zero after cancellation and zero restart turns; observed saved=${savedCount}, remaining=${afterCancel}, turns=${restarted}, error=${String(error).split('\n')[0]}.`;
  } finally {
    rmSync(treeBase, { recursive: true, force: true });
  }
}

const scenario: SimWorldScenario = {
  id: 'WAKE-RESTART-FROM-THE-REAL-START',
  title: 'restart the shipped TUI with a restored or cancelled wake',
  async run(ctx) {
    const failures: string[] = [];
    // Independent roots allow the two real terminal cases to run concurrently within the scene wall cap.
    const [core, edgeResult] = await Promise.allSettled([realEntry[0]!.run(ctx), cancelled(ctx.universeRoot)]);
    if (core.status === 'rejected') {
      const detail = String(core.reason).split('\n')[0];
      failures.push(`C1 expected one restored wake turn through the shipped TUI; observed ${detail}`);
      failures.push(`U1 expected the test-universe shipped TUI to restore and fire once; observed ${detail}`);
    } else if (!core.value.ok) {
      const detail = core.value.diff.split('\n')[0];
      failures.push(`C1 expected one restored wake turn through the shipped TUI; observed ${detail}`);
      failures.push(`U1 expected the test-universe shipped TUI to restore and fire once; observed ${detail}`);
    }
    if (edgeResult.status === 'rejected') failures.push(`E1 expected zero cancelled wake turns; observed ${String(edgeResult.reason).split('\n')[0]}.`);
    else if (edgeResult.value) failures.push(edgeResult.value);
    ctx.recorder.event('wake-restart-real-start', { failures });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
