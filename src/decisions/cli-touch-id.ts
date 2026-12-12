// CROWN-DECISION-CLI-OOB-CONFIRM — the alternative path: the device owner's biometric check (macOS Touch ID) on the local terminal.
// Off unless graphs/policies/decision-cli-confirm.yaml turns it on. Refused over ssh, without a terminal, off macOS. Biometrics only —
// never the password fallback (an agent on the machine could be handed a password; it cannot be handed a finger).
// A Touch ID decision records via = cli+touchid; review waivers do not count it as a crown signature (crown_via stays Telegram).
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export const TOUCH_ID_VIA = 'cli+touchid' as const;
export const TOUCH_ID_SCRIPT = resolve(import.meta.dir, 'touch-id-auth.swift');

export interface TouchIdEnv { env: Record<string, string | undefined>; stdinTty: boolean; stdoutTty: boolean; platform: string; enabled: boolean }

/** Null = the local check may run · else why it is refused (the caller falls back to the Telegram confirm card). */
export function touchIdRefusal(t: TouchIdEnv): string | null {
  if (!t.enabled) return 'touch-id 경로가 정책에서 꺼져 있다(graphs/policies/decision-cli-confirm.yaml touch_id.enabled)';
  if (t.platform !== 'darwin') return 'macOS 에서만 쓸 수 있다';
  if (t.env.SSH_CONNECTION || t.env.SSH_CLIENT || t.env.SSH_TTY) return '원격 ssh 세션에서는 쓸 수 없다 — 텔레그램 확인 카드를 쓴다';
  if (!t.stdinTty || !t.stdoutTty) return '사람 터미널(TTY)에서만 쓸 수 있다';
  return null;
}

/** Runs the biometric prompt. True only on a successful owner check (exit 0 with the exact success line). */
export function runTouchId(reason: string, run: typeof spawnSync = spawnSync): boolean {
  const r = run('/usr/bin/swift', [TOUCH_ID_SCRIPT, reason.slice(0, 120)], { encoding: 'utf8', timeout: 120_000, stdio: ['inherit', 'pipe', 'pipe'] });
  return r.status === 0 && String(r.stdout ?? '').trim().split('\n').at(-1) === 'touch-id:ok';
}
