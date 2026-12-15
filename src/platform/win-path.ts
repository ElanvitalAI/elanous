import { posix, win32 } from 'node:path';
import { detectLocale } from '../expression/locale.js';

export function platformPaths(platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? win32 : posix;
}

// Win32 ABI: MAX_PATH includes the terminating NUL. Only namespace fully
// qualified paths, after normal path resolution and traversal checks.
const MAX_PATH = 260; // not-policy: Win32 MAX_PATH ABI (windef.h), including the terminating NUL
export function nativeFilePath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || path.length < MAX_PATH || !/^(?:[a-z]:[\\/]|\\\\[^?.])/i.test(path)) return path;
  return win32.toNamespacedPath(path);
}

export function sameStatePath(left: string | undefined, right: string, platform: NodeJS.Platform): boolean {
  if (left === right) return true;
  // Preserve case and components, including '..'. Don't conflate distinct roots.
  return platform === 'win32' && left !== undefined && /^[a-z]:[\\/]/i.test(left)
    && left.replaceAll('/', '\\') === right.replaceAll('/', '\\');
}

const configDenied = {
  en: 'OneDrive configuration unavailable. Using default markets.',
  ko: 'OneDrive 설정을 읽을 수 없어 기본 마켓을 사용합니다.',
};

export function oneDriveConfigWarning(path: string, code: string | undefined, platform: NodeJS.Platform = process.platform, syscall?: string) {
  if (platform !== 'win32' || (code !== 'EACCES' && code !== 'EPERM' && !(code === 'EUNKNOWN' && syscall === 'open'))
    || !/(?:^|[\\/])OneDrive(?: - [^\\/]+)?[\\/]/i.test(path)) return;
  return `[${code}] ${configDenied[detectLocale() === 'ko' ? 'ko' : 'en']}`;
}

const gitCwdTooLong = {
  en: 'Git repository path is too long. Move the project to a shorter path.',
  ko: 'Git 저장소 경로가 너무 깁니다. 프로젝트를 더 짧은 경로로 옮기세요.',
};

export function checkGitCwd(repo: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32' && repo.length >= MAX_PATH) {
    throw new Error(gitCwdTooLong[detectLocale() === 'ko' ? 'ko' : 'en']);
  }
}
