/** Classify a failed WSL distro listing; a successful listing is handled by the caller. */
export async function classifyWslListFailure(code: number | null, listText: string, hasDistros: boolean, version: () => Promise<number | null>, registration: () => Promise<'empty' | 'nonempty' | 'unknown'>): Promise<{ kind: 'wsl-missing' | 'wsl-no-distro' } | { kind: 'down'; reason: string }> {
  if (code === null) return { kind: 'wsl-missing' };
  if (!hasDistros && (code === -1 || code === 0xffffffff)) {
    if (await version() === 0) {
      if (await registration() === 'empty') return { kind: 'wsl-no-distro' };
    } else if (/^Windows Subsystem for Linux is not installed\./im.test(listText)) {
      return { kind: 'wsl-missing' };
    }
  }
  return { kind: 'down', reason: `wsl list exited ${code}` };
}

export function wslInstallKitMode(kind: 'wsl-missing' | 'wsl-no-distro' | 'wsl-no-eln' | 'wsl-setup-incomplete'): 'elevate' | 'user' {
  return kind === 'wsl-missing' ? 'elevate' : 'user';
}
