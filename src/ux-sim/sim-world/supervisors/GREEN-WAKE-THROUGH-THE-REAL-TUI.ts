// Shipped terminal entry, isolated seat, fake model. The mail assertion is the existing real-entry scene.
import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldScenarios as mailScenes } from './WAKE-MAIL-REACHES-THE-TURN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = resolve(import.meta.dir, '../../../..');
const seat = 'SIM-OP';
function linkTree(from: string, to: string): void {
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) { symlinkSync(readlinkSync(from), to); return; }
  if (stat.isDirectory()) { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) linkTree(join(from, name), join(to, name)); return; }
  try { linkSync(from, to); } catch { copyFileSync(from, to); }
}
function fixture(base: string): string {
  const tree = join(base, 'tree'); mkdirSync(tree, { recursive: true });
  for (const part of ['src', 'bin', 'graphs']) linkTree(join(source, part), join(tree, part));
  for (const name of readdirSync(source)) if (name !== '.git' && name !== '.elanous-test' && !existsSync(join(tree, name))) symlinkSync(join(source, name), join(tree, name));
  const policy = join(tree, 'graphs/policies/seat-roles.yaml');
  const original = readFileSync(policy, 'utf8');
  if (!original.includes('seats:\n')) throw new Error('expected seats mapping');
  unlinkSync(policy); writeFileSync(policy, original.replace('seats:\n', 'seats:\n  SIM-OP:\n    kind: coordinator\n    pool: false\n'));
  return tree;
}
function inputs(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
    const row = JSON.parse(line) as { messages?: { role?: string; content?: unknown }[] };
    return JSON.stringify(row.messages?.filter(m => m.role === 'user').at(-1)?.content ?? '');
  });
}
const scenario: SimWorldScenario = {
  id: 'GREEN-WAKE-THROUGH-THE-REAL-TUI', title: 'wake and mail reach real terminal turns',
  async run(ctx) {
    const failures: string[] = [];
    let treeBase: string | undefined;
    let before = '', after = '', passiveTurns = -1, wakeTurns = -1, firstExit: number | null = null, restartExit: number | null = null;
    try {
      treeBase = mkdtempSync(join(tmpdir(), 'sc2821-tree-'));
      const tree = fixture(treeBase), base = ctx.universeRoot, root = join(base, 'seats', seat), home = join(base, 'home');
      const seatRoot = join(base, 'seat-state'), wakeFile = join(seatRoot, seat, 'wakeups.json');
      const passiveCapture = join(base, 'passive.jsonl'), wakeCapture = join(base, 'wake.jsonl');
      mkdirSync(root, { recursive: true }); mkdirSync(home, { recursive: true });
      writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      const common = { HOME: home, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
        ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TUI_GOAL_CONTINUE: '0', ELANOUS_SEAT_STATE: seatRoot, ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SC2821_OK' };
      const args = [join(tree, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'];
      let passive: Promise<unknown> | undefined; let passiveDone = false; let passiveError = '';
      const first = await mockSeatPtySequence({ executable: process.execPath, args, root, rows: 30, cols: 110,
        env: { ...common, ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'SC2821_SCHEDULE', name: 'ScheduleWakeup', args: { delaySeconds: 60, reason: 'SC2821_WAKE' } }) },
        ready: { label: 'owner boot', until: s => s.includes('○ idle'), timeoutMs: 60_000 },
        steps: [{ label: 'schedule', text: 'SC2821_SCHEDULE', timeoutMs: 40_000, until: () => existsSync(wakeFile) && readFileSync(wakeFile, 'utf8').includes('SC2821_WAKE') },
          { label: 'passive', timeoutMs: 60_000, until: () => {
            if (!passive) {
              before = readFileSync(wakeFile, 'utf8');
              let until = 0;
              passive = mockSeatPtySequence({ executable: process.execPath, args, root, rows: 30, cols: 110,
                env: { ...common, ELANOUS_TEST_FAST_WAKEUP_CLOCK: '1', ELANOUS_TEST_FAKE_LLM_CAPTURE: passiveCapture },
                ready: { label: 'passive boot', until: s => s.includes('PASSIVE'), timeoutMs: 40_000 },
                steps: [{ label: 'observe', until: () => { until ||= Date.now() + 5_000; return Date.now() >= until; } }], exitTimeoutMs: 15_000,
              }).then(r => { passiveTurns = inputs(passiveCapture).length; after = readFileSync(wakeFile, 'utf8'); if (r.exitCode !== 0) passiveError = `exit ${r.exitCode}`; }, e => { passiveError = String(e).split('\n')[0] ?? String(e); }).finally(() => { passiveDone = true; });
            }
            return passiveDone;
          } }], exitTimeoutMs: 15_000 });
      firstExit = first.exitCode;
      if (passive) await passive;
      if (passiveError || passiveTurns !== 0 || before !== after) failures.push(`E1 expected 0 passive turns and unchanged wake file; observed ${passiveTurns} turns and ${before === after ? 'unchanged' : 'changed'} file${passiveError ? ` (${passiveError})` : ''}.`);
      let started = 0;
      const restarted = await mockSeatPtySequence({ executable: process.execPath, args, root, rows: 30, cols: 110,
        env: { ...common, ELANOUS_TEST_FAST_WAKEUP_CLOCK: '1', ELANOUS_TEST_FAKE_LLM_CAPTURE: wakeCapture },
        ready: { label: 'restart', until: s => s.includes('○ idle'), timeoutMs: 60_000 },
        steps: [{ label: 'observe restored wake', timeoutMs: 30_000, until: () => { if (!started) started = Date.now(); return Date.now() - started > 12_000; } }], exitTimeoutMs: 15_000 });
      restartExit = restarted.exitCode;
      wakeTurns = inputs(wakeCapture).filter(s => s.includes('SC2821_WAKE')).length;
    } catch (e) {
      const detail = String(e).split('\n')[0];
      if (passiveTurns < 0) failures.push(`E1 expected 0 passive turns and unchanged wake file; observed unavailable (${detail}).`);
      if (wakeTurns < 0) failures.push(`C1 expected 1 restored wake turn; observed unavailable (${detail}).`);
      if (wakeTurns < 0) failures.push(`U1 expected restart through shipped entry and 1 wake turn; observed unavailable (${detail}).`);
    } finally { if (treeBase) rmSync(treeBase, { recursive: true, force: true }); }
    if (wakeTurns >= 0 && wakeTurns !== 1) failures.push(`C1 expected 1 restored wake turn; observed ${wakeTurns}.`);
    if (wakeTurns >= 0 && (wakeTurns !== 1 || firstExit !== 0 || restartExit !== 0)) failures.push(`U1 expected 1 wake turn and two successful shipped entry exits; observed ${wakeTurns} turns and exits ${firstExit}, ${restartExit}.`);
    try {
      const mail = await mailScenes[0]!.run(ctx);
      if (!mail.ok) failures.push(`C1 expected 1 mail turn carrying its exact id; observed failure (${String(mail.diff ?? mail.reason).split('\n')[0]}).`);
    } catch (e) { failures.push(`C1 expected 1 mail turn carrying its exact id; observed unavailable (${String(e).split('\n')[0]}).`); }
    ctx.recorder.event('real-wake-restart', { passiveTurns, before, after, wakeTurns, firstExit, restartExit });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
