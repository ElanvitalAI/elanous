/**
 * Path bridge between a Windows project folder and the same folder seen from inside WSL.
 * Only drive-letter paths and \\wsl.localhost (\\wsl$) shares are mapped; anything else
 * (network shares, relative paths) returns null so the caller can refuse instead of guessing.
 */

const DISTRO_NAME = /^(?!\.{1,2}$)[\w.-](?:[\w .-]*[\w.-])?$/;

export function windowsToWslPath(windowsPath: string, distro?: string): string | null {
  const path = windowsPath.trim();
  const drive = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(path);
  if (drive) {
    const rest = (drive[2] ?? '').split(/[\\/]+/).filter(Boolean).join('/');
    return `/mnt/${drive[1]!.toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(?:\\(.*))?$/i.exec(path);
  if (unc) {
    if (!DISTRO_NAME.test(unc[1]!)) return null;
    if (distro && unc[1]!.toLowerCase() !== distro.toLowerCase()) return null;
    const rest = (unc[2] ?? '').split('\\').filter(Boolean).join('/');
    return `/${rest}`;
  }
  return null;
}

export function wslToWindowsPath(linuxPath: string, distro: string): string | null {
  if (!linuxPath.startsWith('/') || !DISTRO_NAME.test(distro)) return null;
  const segments = linuxPath.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '..')) return null;
  const mount = /^mnt$/.test(segments[0] ?? '') && /^[a-z]$/i.test(segments[1] ?? '');
  if (mount) {
    const rest = segments.slice(2).join('\\');
    return `${segments[1]!.toUpperCase()}:\\${rest}`;
  }
  return `\\\\wsl.localhost\\${distro}${segments.length ? `\\${segments.join('\\')}` : ''}`;
}
