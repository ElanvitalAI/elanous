/**
 * Is WSL itself on this PC — read from facts that do not change with the Windows language (its services, the Store package's
 * wsl.exe), never from the inbox wsl.exe stub. On a PC without WSL that stub asks «press any key to install» in the Windows
 * language and exits 1 with no output (12-14 Korean Windows 11 25H2, WSL and VMP disabled): the old English-text match read it
 * as «down», so the desktop sat on «Wait for Elanous to answer» and never offered the one-UAC install.
 * `true` = that fact is present · `false` = measured absent · `null` = could not be read.
 */
export type WslPresence = 'installed' | 'missing' | 'unknown';
export function wslPresenceFrom(facts: { services: ReadonlyArray<boolean | null>; storeExe: boolean | null }): WslPresence {
  if (facts.storeExe === true || facts.services.some((service) => service === true)) return 'installed';
  // «missing» only when every fact was measured absent — an unreadable one keeps the old path (never a wrong elevation).
  if (facts.storeExe === false && facts.services.length > 0 && facts.services.every((service) => service === false)) return 'missing';
  return 'unknown';
}

/** `sc.exe query <service>` exit code → present · absent · unreadable. Win32 codes, the same in every Windows language:
 *  0 = the service exists · 1060 ERROR_SERVICE_DOES_NOT_EXIST = absent · anything else (5 access denied, a timeout, no sc.exe) = null.
 *  WSL-PRESENCE-BUN-EXIT-CODE: Bun on Windows reports only the low 8 bits of an exit code (1060 → 36, measured with Bun 1.4.2), so the
 *  eln CLI sees 36 where the desktop (Node) sees 1060. 36 alone is a file-sharing error the service manager never returns. */
const SERVICE_DOES_NOT_EXIST = 1060;
export function serviceFromScExit(code: number | null): boolean | null {
  if (code === 0) return true;
  return code === SERVICE_DOES_NOT_EXIST || code === (SERVICE_DOES_NOT_EXIST & 0xff) ? false : null;
}

/** Classify a failed WSL distro listing; a successful listing is handled by the caller. No output text is read (it is localized). */
export async function classifyWslListFailure(code: number | null, hasDistros: boolean, presence: WslPresence, registration: () => Promise<'empty' | 'nonempty' | 'unknown'>): Promise<{ kind: 'wsl-missing' | 'wsl-no-distro' } | { kind: 'down'; reason: string }> {
  if (code === null || presence === 'missing') return { kind: 'wsl-missing' };
  if (!hasDistros && presence === 'installed' && await registration() === 'empty') return { kind: 'wsl-no-distro' };
  return { kind: 'down', reason: `wsl list exited ${code}` };
}

export function wslInstallKitMode(kind: 'wsl-missing' | 'wsl-no-distro' | 'wsl-no-eln' | 'wsl-setup-incomplete'): 'elevate' | 'user' {
  return kind === 'wsl-missing' ? 'elevate' : 'user';
}
