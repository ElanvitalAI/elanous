// WIN-INSTALLER-NAME-SELF-KILL (rtcu9 12-17 Azure x64 실측) — an electron-builder NSIS installer first runs
// `taskkill /IM "<product>.exe" /T /F` to close a running app. An installer FILE named like the product exe kills itself:
// rc 1 in ~2 s, no install folder (also the 12-17 ARM64 «rc 1»). One rule for every place that names or stages an installer
// (the build's exe asset · the feed stage · the real-machine runner policy): the file name ends in `-setup.exe` and is not
// the product exe name.

/** Base name of a Windows or POSIX path. */
const base = (path: string): string => path.split(/[\\/]/).pop() ?? '';

/** Why this installer file name is refused, or null when it is safe. `productExe` = the installed app's exe (e.g. Atelier.exe). */
export function installerNameRefusal(path: string, productExe?: string): string | null {
  const name = base(path);
  if (productExe !== undefined && name.toLowerCase() === base(productExe).toLowerCase())
    return `installer «${name}» = product exe — NSIS taskkill /IM ${base(productExe)} would kill the installer itself`;
  if (!/-setup\.exe$/i.test(name)) return `installer «${name}» must end in -setup.exe (never a product exe name)`;
  return null;
}

/** True when the installer file name would make NSIS kill its own process. */
export const selfKillName = (installer: string, exe: string): boolean => installerNameRefusal(installer, exe) !== null;
