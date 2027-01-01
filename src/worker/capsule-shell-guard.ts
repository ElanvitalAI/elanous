import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { ClosedLogin } from '../kit/capsule-login/index.js';
import { ghApiWrite } from '../kit/gh-governor/api-write.js';
import { inspectHarnessCommandWriteTargets } from '../harness/harness-write-boundary.js';

export interface CapsuleShellConfinement {
  readonly committerName?: string;
  readonly artifactsDir?: string;
  /** The temp folder of the body. Inside the sandbox it is /tmp. */
  readonly scratchDir?: string;
  readonly hookDirs?: readonly string[];
  readonly gitMetadataDirs?: readonly string[];
  /** The host's GitHub login is not inside. */
  readonly login?: ClosedLogin;
}

const TEMP = canonicalPath('/tmp');
const REFUSED_PREFIX = 'workspace-requires-child-harness';

function canonicalPath(targetPath: string): string {
  const resolved = resolve(targetPath);
  const tail: string[] = [];
  let probe = resolved;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return resolved;
    tail.unshift(probe.slice(parent === sep ? parent.length : parent.length + 1));
    probe = parent;
  }
  try {
    const real = realpathSync(probe);
    return tail.length ? join(real, ...tail) : real;
  } catch {
    return resolved;
  }
}

function isWithin(target: string, root: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

const READ_ONLY_SYSTEM_PREFIXES = ['/usr/', '/bin/', '/sbin/', '/lib/', '/etc/', '/System/', '/Library/', '/opt/', '/proc/'];
const DEVICE_PATHS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/zero', '/dev/urandom', '/dev/random']);
const INLINE_EXEC_RE = /\b(?:python3?|node|bun|sh|bash|zsh|perl|ruby)\s+(?:-[a-zA-Z]*[ce]|--eval)\b|\beval\b/;
const WRITE_CMD_RE = /\b(?:cp|mv|rm|rmdir|touch|mkdir|ln|chmod|chown|dd|tee|install|truncate|sed\s+-i|git\s+-C)\b/;

function detectResultGateBypass(command: string): string | null {
  if (/\bgit\b[^;\n|&]*\bpush\b[^;\n|&]*--no-verify\b/.test(command)) {
    return `${REFUSED_PREFIX}: capsule shell refused git push --no-verify`;
  }
  if (/\bgit\b[^;\n|&]*\s-c\s+['"]?core\.hooksPath\s*=/.test(command)
    || /\bgit\b[^;\n|&]*\bconfig\b[^;\n|&]*\bcore\.hooksPath\b/.test(command)
    || /\bGIT_CONFIG_(?:PARAMETERS|KEY_\d+|VALUE_\d+)\b[^;\n]*hooksPath/i.test(command)) {
    return `${REFUSED_PREFIX}: capsule shell refused core.hooksPath override`;
  }
  const written = ghApiWrite(command);
  if (written) return `${REFUSED_PREFIX}: capsule shell refused GitHub API write (${written})`;
  if (/\b(?:curl|wget)\b[^;\n|&]*api\.github\.com\/repos\/[^/\s]+\/[^/\s]+\/contents\b/i.test(command)) {
    return `${REFUSED_PREFIX}: capsule shell refused GitHub file API write`;
  }
  return null;
}

function extractExplicitPathTokens(command: string, cwd: string): string[] {
  const paths: string[] = [];
  const tokenRe = /(?:^|[\s'"=(,])((?:\/|\.\.\/|~\/)[^\s'";|&)>`]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(command)) !== null) {
    const raw = match[1]!;
    const resolved = raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : isAbsolute(raw) ? raw : resolve(cwd, raw);
    paths.push(canonicalPath(resolved));
  }
  return paths;
}

/** Reject native file-tool writes outside the capsule or into protected Git settings. */
export function capsuleFileWriteReject(target: string, cwd: string, confinement: CapsuleShellConfinement): string | null {
  const path = canonicalPath(target);
  const roots = [cwd, confinement.artifactsDir, confinement.scratchDir].filter((p): p is string => !!p).map(canonicalPath);
  const protectedPaths = [join(cwd, '.git', 'hooks'), join(cwd, '.git', 'capsule-hooks'), join(cwd, '.git', 'config'), join(cwd, '.git', 'config.worktree'), ...(confinement.hookDirs ?? [])].map(canonicalPath);
  if (protectedPaths.some(root => isWithin(path, root)) || !roots.some(root => isWithin(path, root))) {
    return `${REFUSED_PREFIX}: capsule file write refused: ${path}`;
  }
  return null;
}

/** Confines a subagent capsule's Bash command to its workspace and artifactsDir, blocking hook edits and push-gate bypasses. */
export function capsuleShellCommandReject(
  command: string,
  cwd: string,
  confinement: CapsuleShellConfinement = {},
): string | null {
  const bypass = detectResultGateBypass(command);
  if (bypass) return bypass;

  const canonicalCwd = canonicalPath(cwd);
  const allowedRoots = [canonicalCwd];
  if (confinement.artifactsDir) allowedRoots.push(canonicalPath(confinement.artifactsDir));

  const hookPaths = new Set<string>([
    canonicalPath(join(cwd, '.git', 'hooks')),
    canonicalPath(join(cwd, '.git', 'capsule-hooks')),
    canonicalPath(join(cwd, '.git', 'config')),
    canonicalPath(join(cwd, '.git', 'config.worktree')),
    ...(confinement.hookDirs ?? []).map(canonicalPath),
  ]);

  const isHookPath = (target: string) => [...hookPaths].some(h => isWithin(target, h));
  if (confinement.scratchDir) allowedRoots.push(canonicalPath(confinement.scratchDir));
  // Only Linux overlays /tmp with scratch. Refuse any pre-existing host entry,
  // including names that also exist in scratch, so refusals identify the path.
  const isOwnTemp = (target: string): boolean => {
    if (process.platform !== 'linux' || !confinement.scratchDir || !existsSync(confinement.scratchDir) || !isWithin(target, TEMP)) return false;
    const first = target.slice(TEMP.length + 1).split(sep);
    return !existsSync(join(TEMP, first[0]!));
  };
  const isAllowedWrite = (target: string) =>
    DEVICE_PATHS.has(target)
    || isOwnTemp(target)
    || allowedRoots.some(root => isWithin(target, root));

  const parsed = inspectHarnessCommandWriteTargets(command, cwd);
  const targets = parsed.targets;

  for (const rawTarget of targets) {
    const target = canonicalPath(rawTarget);
    if (isHookPath(target)) {
      return `${REFUSED_PREFIX}: capsule shell refused hook/config write: ${target}`;
    }
    if (!isAllowedWrite(target)) {
      return `${REFUSED_PREFIX}: capsule shell refused write outside workspace: ${target}`;
    }
  }

  if (!parsed.known && (INLINE_EXEC_RE.test(command) || WRITE_CMD_RE.test(command) || />{1,2}/.test(command))) {
    for (const target of extractExplicitPathTokens(command, cwd)) {
      if (isHookPath(target)) {
        return `${REFUSED_PREFIX}: capsule shell refused hook/config write: ${target}`;
      }
      if (!isAllowedWrite(target) && !READ_ONLY_SYSTEM_PREFIXES.some(p => target.startsWith(p))) {
        return `${REFUSED_PREFIX}: capsule shell refused write outside workspace: ${target}`;
      }
    }
  }

  return null;
}
