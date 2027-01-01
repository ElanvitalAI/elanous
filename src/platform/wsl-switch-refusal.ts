// The switch to WSL runs in three processes (this app → the CLI on Windows → the CLI in Ubuntu). What they tell each other beyond
// «done»: the app's own place, so that the restart opens the app and Ubuntu gets the app's version; and why the switch ended on
// Windows, so that the app can say it. Names of keys only, never a value.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import policyPack from '../../graphs/policies/desktop-win-native-fallback.yaml';
import { limitedModeLocale } from '../ui/windows-limited-mode.js';

const reasons = policyPack.windows.upgrade.en.reasons;
/** `step` = where a copy stopped and what kind of fault it was (for the log, not for the person): fixed words of ours, never a message. */
export interface SwitchRefusal { readonly reason: keyof typeof reasons; readonly names: readonly string[]; readonly step?: string }

const KEY_NAME = /^[\w.:/-]{1,120}$/;
const STEP = /^[\w./ -]{1,120}$/;
const SHOWN_NAMES = 5; // not-policy: how many key names fit one message

export function switchRefusal(reason: unknown, names?: unknown, step?: unknown): SwitchRefusal | null {
  if (typeof reason !== 'string' || !Object.hasOwn(reasons, reason)) return null;
  const known = Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && KEY_NAME.test(name)) : [];
  return { reason: reason as SwitchRefusal['reason'], names: known, ...(typeof step === 'string' && STEP.test(step) ? { step } : {}) };
}

const LINE = 'WSL_SWITCH_REFUSED ';
export const switchRefusalLine = (refusal: SwitchRefusal): string => LINE + JSON.stringify(refusal);
export function parseSwitchRefusal(stdout: string): SwitchRefusal | null {
  // A login shell or the command itself may say something first.
  const line = stdout.split(/\r?\n/).filter(one => one.startsWith(LINE)).at(-1);
  if (!line) return null;
  try {
    const { reason, names, step } = JSON.parse(line.slice(LINE.length)) as Record<string, unknown>;
    return switchRefusal(reason, names, step);
  } catch { return null; }
}

export function switchRefusalText(refusal: SwitchRefusal, locale?: string): string {
  const shown = refusal.names.slice(0, SHOWN_NAMES).join(', ') + (refusal.names.length > SHOWN_NAMES ? ' …' : '');
  return policyPack.windows.upgrade[limitedModeLocale(locale)].reasons[refusal.reason].replace('{names}', () => shown);
}

/** The part of the desktop's message box that this sentence fills. Written here because `src/` is also checked and run where no desktop is installed. */
export interface StayedBox { type: 'info'; title: string; message: string; detail: string; buttons: string[] }

/** «Elanous stays on Windows», why, and what to do. */
export async function sayStayedOnWindows(refusal: SwitchRefusal, locale: string | undefined, ask: (options: StayedBox) => Promise<unknown>): Promise<void> {
  const t = policyPack.windows.upgrade[limitedModeLocale(locale)];
  await ask({ type: 'info', title: 'Elanous', message: t.stayed, detail: switchRefusalText(refusal, locale), buttons: [t.understood] });
}

/** The reason waits in a file: the app that must say it may open only after the switch is over. */
export function createSwitchNote(stateDir: string) {
  const path = join(stateDir, 'switch-note.json');
  return {
    write(refusal: SwitchRefusal): void {
      try {
        mkdirSync(dirname(path), { recursive: true });
        // ps1-encoding: not-ps1 the app's own JSON note
        writeFileSync(path, `${JSON.stringify(refusal)}\n`);
      } catch (error) { console.warn('[desktop] the reason of the switch was not kept', error); }
    },
    /** Read once, then gone. */
    take(): SwitchRefusal | null {
      if (!existsSync(path)) return null;
      try {
        const { reason, names, step } = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        return switchRefusal(reason, names, step);
      } catch { return null; } finally { rmSync(path, { force: true }); }
    },
  };
}

export interface SwitchHandover { readonly appExe?: string; readonly resourcesDir?: string }
const HANDOVER_ENV = 'ELANOUS_DESKTOP_SWITCH';
export const switchHandoverEnv = (handover: SwitchHandover): Record<string, string> => ({ [HANDOVER_ENV]: JSON.stringify(handover) });

/** Set only by the desktop app. An older CLI does not read it and works as before. */
export function readSwitchHandover(env: NodeJS.ProcessEnv): SwitchHandover {
  try {
    const { appExe, resourcesDir } = JSON.parse(env[HANDOVER_ENV] ?? '{}') as Record<string, unknown>;
    const place = (value: unknown): value is string => typeof value === 'string' && (isAbsolute(value) || win32.isAbsolute(value))
      && !/["\r\n]/.test(value) && existsSync(value);
    return { ...(place(appExe) ? { appExe } : {}), ...(place(resourcesDir) ? { resourcesDir } : {}) };
  } catch { return {}; }
}
