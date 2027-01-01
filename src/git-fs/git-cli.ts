import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import {
  evaluatePushAttribution,
  injectCommitTrailersIntoArgs,
  resolveAuthorFingerprint,
} from '../kit/land-attribution/index.js';
import { hasCliStderrSink, writeCliStderr } from './cli-stderr.js';
import {
  callingSeatFromEnv,
  decidePushSeatOwnership,
  delegatedSeatsOf,
  evaluatePushSafety,
  foreignPushRefusal,
  inspectPushCommand,
  PUSH_HUMAN_BYPASS_ENV,
  seatLabelOf,
  seatOfRefName,
} from './push-ownership.js';
import { runGitWithRetry, type GitRunner } from './retry.js';

const LF = 0x0a;
const HELP_ARGUMENTS = new Set(['--help', '-h']);
const HELP_GUIDANCE = "[elanous git] Wraps git and automatically retries transient lock failures. Pushes to another seat's open PR branch or branch prefix are refused unless the PR carries a 'delegates:<SEAT>' label for the calling seat; --force-owner records an explicit override; uncertain push forms pass through with an observation. A final result line such as '[git] status ok rc=0' is written to stderr. Git's own help follows.\n";

const GLOBAL_OPTIONS_WITH_OPERANDS = new Set([
  '-C',
  '-c',
  '--config-env',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
]);

// ⛔⭐⭐ 「실패했다」와 「아무것도 안 바뀌었다」는 «다른 값»이다.
//   충돌로 멈춘 merge 는 rc=1 이지만 ***작업 트리엔 머지가 절반 들어가 있다***. 상태 줄이
//   `FAILED rc=1` 뿐이면 읽는 쪽이 「아무 일도 없었다」로 읽고 되돌려서 «작업을 잃는다».
//   ⛔ 그래도 「성공했다」고 «쓰지 않는다» — 쓰는 것은 「트리가 바뀌었다」는 사실뿐이다.
//
// ⛔⭐⭐⭐ 판정 근거는 «출력»이 아니라 «파일시스템 상태»다. 이유 둘:
//   ⓐ 출력은 «남의 글»을 나르는 통로다 — `git diff` 가 그 문구를 담은 diff 를 내면 오탐이 된다.
//   ⓑ git 은 이 진단을 «로케일에 따라 번역»한다 — 영어가 아니면 표지가 «조용히» 사라진다.
//   ⇒ git 이 «남기는 파일»은 번역되지 않고 남의 글이 흉내낼 수 없다.
interface WorktreeStateProbe {
  /** 상태 이름 — 「무엇이 중단됐나」. ⛔ 「충돌」이라 «단정하지 않는다»(아래 참조). */
  readonly kind: string;
  /** git 이 「중단된 작업」을 표시하려고 git-dir 에 남기는 경로들(하나라도 있으면 참). */
  readonly markers: readonly string[];
}

const MERGE_PROBE: WorktreeStateProbe = { kind: 'merge', markers: ['MERGE_HEAD'] };
const REBASE_PROBE: WorktreeStateProbe = { kind: 'rebase', markers: ['rebase-merge', 'rebase-apply', 'REBASE_HEAD'] };
const CHERRY_PICK_PROBE: WorktreeStateProbe = { kind: 'cherry-pick', markers: ['CHERRY_PICK_HEAD'] };

// ⛔ `pull` 은 `pull.rebase=true`·`--rebase` 면 ***rebase 상태***를 남긴다 —
//   MERGE_HEAD 만 보면 그 경우 표지가 «조용히» 사라진다. ⇒ pull 은 둘 다 본다.
// ⛔ 여기 «없는» 하위 명령(revert·am 등)은 실제 경로를 안 재봤기 때문이다 —
//   재보지 않은 것을 계약에 넣으면 그 자체가 「없는 것을 있다고 적는」 형태다.
const SUBCOMMAND_PROBES: Readonly<Record<string, readonly WorktreeStateProbe[]>> = {
  merge: [MERGE_PROBE],
  pull: [MERGE_PROBE, REBASE_PROBE],
  rebase: [REBASE_PROBE],
  'cherry-pick': [CHERRY_PICK_PROBE],
};

/** 원래 argv 에서 하위 명령 «앞»의 전역 옵션만 떼어 낸다 — `-C <dir>` 같은 것이 git-dir 을 바꾼다. */
function globalOptionPrefix(args: string[]): string[] {
  const prefix: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (GLOBAL_OPTIONS_WITH_OPERANDS.has(arg)) {
      prefix.push(arg, args[++index] ?? '');
      continue;
    }
    if (arg.startsWith('-')) { prefix.push(arg); continue; }
    return prefix;
  }
  return prefix;
}

/** 실패한 «그 명령»과 같은 전역 옵션으로 물어야 한다. `-C <dir>` 을 빼면 다른 저장소를 본다. */
function runGitQuery(args: string[], query: string[], env: NodeJS.ProcessEnv): string | undefined {
  const resolved = spawnSync('git', [...globalOptionPrefix(args), ...query], { encoding: 'utf8', env, timeout: 10_000 });
  return resolved.status === 0 ? resolved.stdout : undefined;
}

/** 각 probe 의 마커가 «지금» 있는지. git-dir 을 못 읽으면 `undefined` — false 로 «단정하지 않는다». */
function probeSnapshot(args: string[], probes: readonly WorktreeStateProbe[], env: NodeJS.ProcessEnv): ReadonlyMap<string, boolean> | undefined {
  const gitDir = runGitQuery(args, ['rev-parse', '--absolute-git-dir'], env)?.trim();
  if (!gitDir) return undefined;
  return new Map(probes.map((probe) => [probe.kind, probe.markers.some((marker) => existsSync(join(gitDir, marker)))]));
}

/** ⛔⭐ ***마커가 생겼다 ≠ 충돌이다.*** `git rebase --exec false` 는 충돌 없이도 rebase 상태를 남긴다.
 *  그때 `…-conflict` 라 쓰면 ***안 일어난 일을 적는 것***이다 ⇒ 인덱스의 «해결 안 된 경로»를 따로 묻는다.
 *  ⛔ 그 물음을 «경로 목록»으로 받으면 안 된다 — 충돌 경로가 많으면 기본 `maxBuffer`(1MiB)를 넘겨
 *    실패하고, 그러면 ***진짜 충돌이 `in-progress` 로 거짓 표기***된다.
 *  ✅ `--quiet` 은 산출을 «아예 안 낸다» — 답이 종료 코드로 온다(0=없음 · 1=있음).
 *  ⛔ 그 밖의 종료 코드(≥2)는 「없다」가 아니라 «모른다» — 충돌이라 단정하지 않는다. */
function hasUnmergedPaths(args: string[], env: NodeJS.ProcessEnv): boolean {
  const probe = spawnSync('git', [...globalOptionPrefix(args), 'diff', '--quiet', '--diff-filter=U'], {
    encoding: 'utf8', env, timeout: 10_000,
  });
  return probe.status === 1;
}

/** ⛔⭐ 「지금 마커가 있다」로는 부족하다 — ***이미 중단된 머지가 있는 상태***에서 새 `git merge` 를 치면
 *  그 명령은 「머지를 안 끝냈다」로 실패하는데, 마커는 «원래» 있던 것이다. 그때 표지를 붙이면
 *  ***이번 명령이 뭔가 했다고 거짓말***한다. ⇒ 실행 «전» 스냅샷과 비교해 ***이번에 생긴 것***만 본다.
 *  ⚠️ 정직한 한계: 마커가 «전에도 후에도» 있는 경우(진행 중이던 rebase 가 또 충돌)는 못 가르므로
 *    표지를 «안 붙인다». 거짓 양성보다 거짓 음성을 고른다. */
function newlyLeftState(before: ReadonlyMap<string, boolean> | undefined, after: ReadonlyMap<string, boolean> | undefined): string | undefined {
  if (!before || !after) return undefined;
  for (const [kind, present] of after) {
    if (present && before.get(kind) === false) return kind;
  }
  return undefined;
}

function commitReadsStdin(args: string[]): boolean {
  const start = globalOptionPrefix(args).length + 1;
  // Git accepts abbreviated long options and grouped short options (e.g. -qF-).
  // Skip operands so a literal message or path is not mistaken for an option.
  const operands = new Set(['-m', '--message', '-C', '--reuse-message', '-c', '--reedit-message', '--author', '--date', '--cleanup', '--template', '-t', '--trailer', '--pathspec-from-file']);
  for (let i = start; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') break;
    if (operands.has(arg)) { i++; continue; }
    if (arg.startsWith('--')) {
      const [option, value] = arg.split('=', 2);
      if (option && option.length >= 3 && '--file'.startsWith(option)) {
        if (value === '-' || (value === undefined && args[i + 1] === '-')) return true;
        if (value === undefined) i++;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]!;
        if ('mtCc'.includes(flag)) break; // The rest is this option's operand.
        if (flag === 'F') {
          const value = arg.slice(j + 1);
          if (value === '-' || (value === '' && args[i + 1] === '-')) return true;
          break;
        }
      }
    }
  }
  return false;
}

function gitSubcommand(args: string[]): string {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (GLOBAL_OPTIONS_WITH_OPERANDS.has(arg)) {
      index++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return '(none)';
}

type PushVerification = {
  readonly primaryOutcome: 'CONFIRMED_APPLIED' | 'UNCONFIRMED';
  readonly verification: 'ls-remote' | 'not-attempted';
  readonly reason?: 'unsupported-push-shape' | 'source-ref-unreadable' | 'source-ref-changed' | 'remote-query-failed' | 'ref-mismatch';
  readonly ref?: string;
  readonly expectedSha?: string;
  readonly observedSha?: string;
};

type PushReadback = { targetRef: string; pushUrl: string; expectedSha: string };
type PushTarget = PushReadback & { sourceRef: string; sourceReflog: string; sourceRefFile: string };

/** Accept only a single explicit full branch refspec without command-side effects. */
function explicitBranchPush(args: string[], includeShortForms = false): { remote: string; sourceRef: string; targetRef: string; refspecIndex: number; forceRefspec: boolean; shorthand: boolean } | undefined {
  let commandIndex = -1;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (GLOBAL_OPTIONS_WITH_OPERANDS.has(arg)) { index++; continue; }
    if (arg.startsWith('-')) continue;
    commandIndex = index;
    break;
  }
  if (commandIndex < 0 || args[commandIndex] !== 'push') return undefined;
  const operands: string[] = [];
  const operandIndexes: number[] = [];
  const flagsWithValue = new Set(['-o', '--push-option', '--receive-pack', '--exec']);
  const noValueFlags = new Set(['--force', '-f', '--porcelain', '--verbose', '-v', '--quiet', '-q', '--progress', '--atomic', '--signed']);
  for (let index = commandIndex + 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--force-with-lease' || arg.startsWith('--force-with-lease=')) continue;
    if (flagsWithValue.has(arg)) { index++; if (index >= args.length) return undefined; continue; }
    if ([...flagsWithValue].some((flag) => arg.startsWith(`${flag}=`))) continue;
    if (noValueFlags.has(arg)) continue;
    if (arg.startsWith('-')) return undefined;
    operands.push(arg);
    operandIndexes.push(index);
  }
  if (operands.length !== 2 || operands.some((operand) => !operand || operand.startsWith('-'))) return undefined;
  const [remote, rawRefspec] = operands as [string, string];
  const refspec = rawRefspec.startsWith('+') ? rawRefspec.slice(1) : rawRefspec;
  const separator = refspec.indexOf(':');
  if (separator === 0 || separator !== refspec.lastIndexOf(':')) return undefined;
  const shorthand = includeShortForms && separator < 0 && !refspec.startsWith('refs/');
  const sourceRef = shorthand ? `refs/heads/${refspec}` : separator < 0 ? refspec : refspec.slice(0, separator);
  const targetRef = separator < 0 ? sourceRef : refspec.slice(separator + 1);
  if ((!sourceRef.startsWith('refs/heads/') && !(includeShortForms && sourceRef === 'HEAD')) || !targetRef.startsWith('refs/heads/') || targetRef === 'refs/heads/' || !sourceRef || !targetRef
    || /[*?\[\]]/.test(sourceRef + targetRef) || sourceRef.startsWith('-')) return undefined;
  return { remote, sourceRef, targetRef, refspecIndex: operandIndexes[1]!, forceRefspec: rawRefspec.startsWith('+'), shorthand };
}

/** Snapshot the resolved pre-push hook path and whether it is executable. */
type PrePushHookState = { path: string; executable: boolean };
function prePushHookState(args: string[]): PrePushHookState | undefined {
  const prefix = globalOptionPrefix(args);
  const configuredPath = spawnSync('git', [...prefix, 'config', '--path', '--get', 'core.hooksPath'], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (configuredPath.status === 0 && resolve(configuredPath.stdout.trim()) === '/dev/null')
    return { path: '/dev/null', executable: false };
  if (configuredPath.status !== 0 && configuredPath.status !== 1) return undefined;
  const hookPath = spawnSync('git', [...prefix, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push'], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  const path = hookPath.status === 0 ? hookPath.stdout.trim() : '';
  if (!path) return undefined;
  try {
    const hook = statSync(path);
    return { path, executable: hook.isFile() && (hook.mode & 0o111) !== 0 };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { path, executable: false } : undefined;
  }
}

function samePrePushHookState(left: PrePushHookState, right: PrePushHookState | undefined): boolean {
  return right !== undefined && left.path === right.path && left.executable === right.executable;
}

/** Git must consume the commit we measured, even when the source is packed or its loose ref changes in place. */
function pinPushSource(args: string[], target: PushTarget | undefined): { args: string[]; error?: string; hookState?: PrePushHookState } {
  const push = explicitBranchPush(args);
  if (!push) return { args };
  const source = target ? undefined : spawnSync('git', [...globalOptionPrefix(args), 'rev-parse', '--verify', `${push.sourceRef}^{commit}`], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  const sha = target?.expectedSha ?? (source?.status === 0 ? source.stdout.trim() : '');
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha))
    return { args, error: `push source pin refused: cannot resolve ${push.sourceRef} to a commit` };
  const hookState = prePushHookState(args);
  if (!hookState)
    return { args, error: 'push source pin refused: cannot verify the pre-push hook contract' };
  if (hookState.executable)
    return { args, error: `push source pin refused: an executable pre-push hook requires the original local ref ${push.sourceRef}` };
  const pinned = [...args];
  pinned[push.refspecIndex] = `${push.forceRefspec ? '+' : ''}${sha}:${push.targetRef}`;
  return { args: pinned, hookState };
}

/** A direct URL query is only equivalent when no second insteadOf rewrite would change it. */
function pushUrlIsStable(url: string, prefix: string[]): boolean {
  const configured = spawnSync('git', [...prefix, 'config', '--null', '--get-regexp', '^url\\..*\\.insteadof$'], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (configured.status !== 0 && configured.status !== 1) return false;
  let longest = '';
  let replacement = '';
  let conflictingRewrite = false;
  for (const line of configured.stdout.split('\0').filter(Boolean)) {
    const separator = line.indexOf('\n');
    if (separator < 0) return false;
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    const match = /^url\.(.*)\.insteadof$/i.exec(key);
    if (match && url.startsWith(value)) {
      const candidate = `${match[1]}${url.slice(value.length)}`;
      if (value.length > longest.length) {
        longest = value;
        replacement = candidate;
        conflictingRewrite = false;
      } else if (value.length === longest.length && candidate !== replacement) {
        conflictingRewrite = true;
      }
    }
  }
  return !conflictingRewrite && (!longest || replacement === url);
}

function readSourceReflog(sourceRef: string, prefix: string[]): string | undefined {
  const reflog = spawnSync('git', [...prefix, 'reflog', 'show', '--format=%H%x09%gs', sourceRef], {
    encoding: 'utf8', env: process.env, timeout: 10_000, maxBuffer: Infinity,
  });
  return reflog.status === 0 && reflog.stdout.length > 0 ? reflog.stdout : undefined;
}

/** Only confirm a loose, ordinary branch ref whose file identity and contents remain unchanged. */
function readSourceRefFile(sourceRef: string, expectedSha: string, prefix: string[]): string | undefined {
  const pathResult = spawnSync('git', [...prefix, 'rev-parse', '--git-path', sourceRef], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (pathResult.status !== 0 || !pathResult.stdout.trim()) return undefined;
  const refPath = resolve(process.cwd(), pathResult.stdout.trim());
  try {
    const stat = lstatSync(refPath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink()) return undefined;
    const contents = readFileSync(refPath);
    if (contents.toString('utf8').trim() !== expectedSha) return undefined;
    return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs, contents.toString('hex')].join(':');
  } catch {
    return undefined;
  }
}

/** Capture the requested branch commit and the single effective push URL before running the push. */
function preparePushVerification(args: string[]): PushTarget | undefined {
  const push = explicitBranchPush(args);
  if (!push) return undefined;
  const prefix = globalOptionPrefix(args);
  const source = spawnSync('git', [...prefix, 'rev-parse', '--verify', `${push.sourceRef}^{commit}`], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  const expectedSha = source.status === 0 ? source.stdout.trim() : '';
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(expectedSha)) return undefined;
  const symbolic = spawnSync('git', [...prefix, 'symbolic-ref', '--quiet', push.sourceRef], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (symbolic.status !== 1) return undefined;
  const sourceReflog = readSourceReflog(push.sourceRef, prefix);
  if (!sourceReflog) return undefined;
  const sourceRefFile = readSourceRefFile(push.sourceRef, expectedSha, prefix);
  if (!sourceRefFile) return undefined;
  const pushUrl = singlePushUrl(push.remote, prefix);
  if (!pushUrl) return undefined;
  return { ...push, pushUrl, expectedSha, sourceReflog, sourceRefFile };
}

function singlePushUrl(remote: string, prefix: string[]): string | undefined {
  const urls = spawnSync('git', [...prefix, 'remote', 'get-url', '--push', '--all', remote], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  const pushUrls = urls.status === 0 ? urls.stdout.trim().split(/\r?\n/).filter(Boolean) : [];
  return pushUrls.length === 1 && pushUrlIsStable(pushUrls[0]!, prefix) ? pushUrls[0] : undefined;
}

/** Preserve Git's ref selection and pre-push hook arguments for shorthand and HEAD. */
function prepareShortPushReadback(args: string[]): PushReadback | undefined {
  const push = explicitBranchPush(args, true);
  if (!push || (!push.shorthand && push.sourceRef !== 'HEAD')) return undefined;
  const prefix = globalOptionPrefix(args);
  const pushUrl = singlePushUrl(push.remote, prefix);
  if (!pushUrl) return undefined;
  if (push.shorthand) {
    const resolved = resolvePushTargets(args, push.remote, [args[push.refspecIndex]!], parsePushArgs(args).guardOptions);
    const target = resolved?.targets[0];
    if (resolved?.targets.length !== 1 || target?.source !== push.sourceRef
      || target.branch !== push.targetRef.slice('refs/heads/'.length) || target.remoteUrl !== pushUrl) return undefined;
  }
  const expectedSha = runGitQuery(args, ['rev-parse', '--verify', `${push.sourceRef}^{commit}`], process.env)?.trim();
  if (!expectedSha || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(expectedSha)) return undefined;
  return { targetRef: push.targetRef, pushUrl, expectedSha };
}

function pushBranchCaseMismatch(args: string[]): string | undefined {
  const push = explicitBranchPush(args, true);
  if (!push?.shorthand && !push?.sourceRef.startsWith('refs/heads/')) return undefined;
  const branches = runGitQuery(args, ['for-each-ref', '--format=%(refname)', 'refs/heads'], process.env)?.trim().split('\n') ?? [];
  if (branches.includes(push.sourceRef)) return undefined;
  const matches = branches.filter((ref) => ref.toLowerCase() === push.sourceRef.toLowerCase());
  if (!matches.length) return undefined;
  const source = push.shorthand ? args[push.refspecIndex] : push.sourceRef;
  return `branch name case mismatch: ${source} matches ${matches.map((ref) => push.shorthand ? ref.slice('refs/heads/'.length) : ref).join(', ')}`;
}

function sourceRefUnchanged(push: PushTarget, prefix: string[]): boolean {
  const symbolic = spawnSync('git', [...prefix, 'symbolic-ref', '--quiet', push.sourceRef], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (symbolic.status !== 1) return false;
  const source = spawnSync('git', [...prefix, 'rev-parse', '--verify', `${push.sourceRef}^{commit}`], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  return source.status === 0 && source.stdout.trim() === push.expectedSha
    && readSourceReflog(push.sourceRef, prefix) === push.sourceReflog
    && readSourceRefFile(push.sourceRef, push.expectedSha, prefix) === push.sourceRefFile;
}

/** Compare the unchanged source ref and exact push URL after a failed push. */
function verifyPushAfterFailure(push: PushTarget | undefined, args: string[]): PushVerification {
  if (!push) return { primaryOutcome: 'UNCONFIRMED', verification: 'not-attempted', reason: 'unsupported-push-shape' };
  const prefix = globalOptionPrefix(args);
  if (!sourceRefUnchanged(push, prefix)) {
    return { primaryOutcome: 'UNCONFIRMED', verification: 'not-attempted', reason: 'source-ref-changed', ref: push.targetRef, expectedSha: push.expectedSha };
  }
  const readback = readPushedRef(push, prefix);
  if (readback.reason === 'remote-query-failed') return readback;
  const { observedSha } = readback;
  if (!sourceRefUnchanged(push, prefix)) {
    return { primaryOutcome: 'UNCONFIRMED', verification: 'ls-remote', reason: 'source-ref-changed', ref: push.targetRef, expectedSha: push.expectedSha, ...(observedSha ? { observedSha } : {}) };
  }
  return readback;
}

function readPushedRef(push: PushReadback, prefix: string[]): PushVerification {
  const remote = spawnSync('git', [...prefix, 'ls-remote', '--quiet', push.pushUrl, push.targetRef], {
    encoding: 'utf8', env: process.env, timeout: 10_000,
  });
  if (remote.status !== 0) return { primaryOutcome: 'UNCONFIRMED', verification: 'ls-remote', reason: 'remote-query-failed', ref: push.targetRef, expectedSha: push.expectedSha };
  const lines = remote.stdout.trim().split(/\r?\n/).filter(Boolean);
  const rows = lines.map((line) => {
    const match = /^([0-9a-f]{40}|[0-9a-f]{64})\t(\S+)$/.exec(line);
    return match ? { sha: match[1]!, ref: match[2]! } : undefined;
  });
  if (rows.some((row) => row === undefined)) {
    return { primaryOutcome: 'UNCONFIRMED', verification: 'ls-remote', reason: 'ref-mismatch', ref: push.targetRef, expectedSha: push.expectedSha };
  }
  const targetRows = rows.filter((row): row is { sha: string; ref: string } => row !== undefined && row.ref === push.targetRef);
  const observedSha = targetRows.length === 1 ? targetRows[0]!.sha : undefined;
  return observedSha === push.expectedSha
    ? { primaryOutcome: 'CONFIRMED_APPLIED', verification: 'ls-remote', ref: push.targetRef, expectedSha: push.expectedSha, observedSha }
    : { primaryOutcome: 'UNCONFIRMED', verification: 'ls-remote', reason: 'ref-mismatch', ref: push.targetRef, expectedSha: push.expectedSha, ...(observedSha ? { observedSha } : {}) };
}

function pushPartialOutcomeLine(result: PushVerification, exitCode: number): string {
  if (result.primaryOutcome === 'CONFIRMED_APPLIED') {
    return `[git] push PARTIAL_OUTCOME primary-outcome=CONFIRMED_APPLIED verification=ls-remote ref=${result.ref} sha=${result.expectedSha} rc=${exitCode}`;
  }
  return `[git] push PARTIAL_OUTCOME primary-outcome=UNCONFIRMED verification=${result.verification}${result.reason ? ` reason=${result.reason}` : ''}${result.ref ? ` ref=${result.ref}` : ''} rc=${exitCode}`;
}

function asBuffer(chunk: Buffer | string | null | undefined): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === 'string') return Buffer.from(chunk);
  return Buffer.alloc(0);
}

type PushOwnershipPr = { number: number; headRefName?: string; body?: string; labels?: { name?: string }[]; headRepositoryOwner?: { login?: string }; headRepositoryFullName?: string };
type PushOwnershipDecision = { args: string[]; notice?: string; blocked?: boolean; pendingUncertain?: { seat: string | undefined; reason: string; forceOwner: boolean } };
type PushSafetyGuardResult = { blocked: boolean; notice?: string };

function gitCommandCwd(args: string[]): string {
  let cwd = process.cwd();
  const prefix = globalOptionPrefix(args);
  for (let index = 0; index < prefix.length; index++) {
    if (prefix[index] === '-C') {
      const value = prefix[++index];
      if (value) cwd = resolve(cwd, value);
    }
  }
  return cwd;
}



const PUSH_OPTIONS_WITH_OPERANDS = new Set(['-o', '--push-option', '--receive-pack', '--repo', '--exec', '--recurse-submodules']);
const PUSH_OPTIONS_WITHOUT_OPERANDS = new Set(['-u', '--set-upstream', '-f', '--force', '--dry-run', '--no-dry-run', '--porcelain', '--delete', '--prune', '--mirror', '--all', '--tags', '--follow-tags', '--atomic', '--no-verify', '--thin', '--no-thin', '--quiet', '-q', '--verbose', '-v', '--progress', '--no-progress', '--signed', '--no-signed', '--ipv4', '--ipv6', '--force-with-lease']);
const PUSH_OPTIONS_WITH_INLINE_OPERANDS = ['--push-option=', '--receive-pack=', '--repo=', '--exec=', '--force-with-lease='];

type ParsedPushArgs = { args: string[]; forceOwner: boolean; guardOptions: string[]; dryRun?: boolean; unsupportedOption?: string };

/** Remove our override flag only when it is unambiguously an option, never when Git consumes it as a value. */
function parsePushArgs(args: string[]): ParsedPushArgs {
  const pushIndex = globalOptionPrefix(args).length;
  if (args[pushIndex] !== 'push') return { args, forceOwner: false, guardOptions: [], unsupportedOption: 'push command not found' };
  const removed = new Set<number>();
  let forceOwner = false;
  let dryRun = false;
  let unsupportedOption: string | undefined;
  const guardOptions: string[] = [];
  for (let index = pushIndex + 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') break;
    if (PUSH_OPTIONS_WITH_OPERANDS.has(arg) || /^-[qv]*o$/.test(arg)) {
      if (index + 1 >= args.length) { unsupportedOption ??= `${arg} requires an operand`; continue; }
      guardOptions.push(arg, args[++index]!);
      continue;
    }
    if (PUSH_OPTIONS_WITH_INLINE_OPERANDS.some((option) => arg.startsWith(option))) { guardOptions.push(arg); continue; }
    if (arg === '--force-owner') {
      removed.add(index);
      forceOwner = true;
      continue;
    }
    if (arg === '--dry-run' || arg === '-n' || arg === '--no-dry-run') {
      dryRun = arg !== '--no-dry-run';
      continue;
    }
    // The ownership probe needs porcelain rows even when the actual push is quiet.
    if (arg === '-q' || arg === '--quiet') continue;
    if (PUSH_OPTIONS_WITHOUT_OPERANDS.has(arg)) { guardOptions.push(arg); continue; }
    if (arg.startsWith('-')) { unsupportedOption ??= arg; guardOptions.push(arg); continue; }
  }
  return { args: args.filter((_, index) => !removed.has(index)), forceOwner, guardOptions, dryRun, ...(unsupportedOption ? { unsupportedOption } : {}) };
}

function pushArgs(args: string[]): string[] {
  return args.slice(globalOptionPrefix(args).length + 1);
}

function pushPositionals(args: string[]): string[] {
  const values = pushArgs(args);
  const positionals: string[] = [];
  for (let index = 0; index < values.length; index++) {
    const value = values[index]!;
    if (value === '--') { positionals.push(...values.slice(index + 1)); break; }
    if (PUSH_OPTIONS_WITH_OPERANDS.has(value) || /^-[qv]*o$/.test(value)) { index++; continue; }
    if (PUSH_OPTIONS_WITH_INLINE_OPERANDS.some((option) => value.startsWith(option))) continue;
    if (value.startsWith('-')) continue;
    positionals.push(value);
  }
  return positionals;
}

type ResolvedPushTarget = { remoteUrl: string; source: string; branch: string };
type ResolvedPush = { targets: ResolvedPushTarget[] };
/** A tag, or a branch that the push takes away: judged by its owner too, only never by a prefix that no seat has. */
type OtherRef = { what: 'deletion' | 'tag'; branch: string };
/** What Git says before the push. `others`: tags and deletions. `why`: no answer. */
type AskedPush = ResolvedPush & { others: OtherRef[]; why?: string };

function resolvePushTargets(args: string[], remote: string, refspecs: readonly string[] = [], pushOptions: readonly string[] = []): ResolvedPush | undefined {
  const { targets } = askPushTargets(args, remote, refspecs, pushOptions);
  return targets.length > 0 ? { targets } : undefined;
}

function askPushTargets(args: string[], remote: string, refspecs: readonly string[], pushOptions: readonly string[]): AskedPush {
  const prefix = globalOptionPrefix(args);
  const dryRun = spawnSync('git', [...prefix, 'push', ...pushOptions, '--dry-run', '--porcelain', '--no-verify', remote, ...refspecs], {
    // Keep cwd at the caller's original directory so every relative -C is applied exactly once by Git.
    cwd: process.cwd(), encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
  });
  const unknown = (why: string): AskedPush => ({ targets: [], others: [], why });
  if (dryRun.error) return unknown((dryRun.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? 'Git gave no answer in time' : `Git could not be asked: ${dryRun.error.message}`);

  const targets: ResolvedPushTarget[] = [];
  const lines = [...dryRun.stdout.split(/\r?\n/), ...dryRun.stderr.split(/\r?\n/)];
  const reportedUrls = [...new Set(lines.flatMap((line) => {
    const header = /^To\s+(.+)$/.exec(line);
    return header ? [header[1]!.trim()] : [];
  }))];
  // Git's own last line says why, without a login that may stand in an address.
  if (reportedUrls.length > 1) return unknown('Git named more than one address');
  if (reportedUrls.length === 0) return unknown(dryRun.stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1)?.replace(/\/\/[^/@\s]+@/gu, '//') ?? 'Git named none');
  const remoteUrl = reportedUrls[0]!;
  const others: OtherRef[] = [];
  let otherRefs = false;
  for (const line of lines) {
    const match = /^[ *+=!\-]\s+(\S+):(\S+)(?:\s|$)/.exec(line);
    const source = match?.[1];
    const destination = match?.[2];
    if (remoteUrl && source && destination?.startsWith('refs/heads/')) targets.push({ remoteUrl, source, branch: destination.slice('refs/heads/'.length) });
    else {
      const gone = /^[-!]\s+:(refs\/\S+)/.exec(line)?.[1], ref = gone ?? (source ? destination : undefined);
      if (!ref?.startsWith('refs/')) continue;
      otherRefs = true;
      const other = otherRef(ref, gone !== undefined);
      if (other) others.push(other);
    }
  }
  const unique = [...new Map(targets.map((target) => [`${target.remoteUrl}\0${target.source}\0${target.branch}`, target])).values()];
  return { targets: unique, others, ...(unique.length || otherRefs ? {} : { why: 'Git named none' }) };
}

function otherRef(ref: string, gone: boolean): OtherRef | undefined {
  if (ref.startsWith('refs/tags/')) return { what: 'tag', branch: ref.slice('refs/tags/'.length) };
  return gone ? { what: 'deletion', branch: ref.replace(/^refs\/heads\//u, '') } : undefined;
}

/** The branches the caller named in the command itself: they count when Git gives no answer. undefined = one of them is not certain. */
function namedPushTargets(args: string[], refspecs: readonly string[], options: readonly string[], at: { remoteUrl: string; currentBranch: string; mapped: boolean }): AskedPush | undefined {
  if (!refspecs.length || options.some((option) => ['--mirror', '--all', '--prune'].includes(option))) return undefined;
  const deletes = options.some((option) => option === '--delete' || option === '-d');
  const targets: ResolvedPushTarget[] = [], others: OtherRef[] = [];
  for (const spec of refspecs.map((value) => value.replace(/^\+/u, ''))) {
    const cut = spec.indexOf(':'), source = cut < 0 ? spec : spec.slice(0, cut);
    let to = cut < 0 ? spec : spec.slice(cut + 1);
    if (!to || /[*^\s]/u.test(spec)) return undefined;
    if (deletes || !source) { const other = otherRef(to, true); if (other) others.push(other); continue; }
    if (cut < 0) {
      if (at.mapped) return undefined; // remote.<name>.push may send it elsewhere
      if (to === 'HEAD' || to === '@') { if (!at.currentBranch) return undefined; to = `refs/heads/${at.currentBranch}`; }
      else if (!to.startsWith('refs/') && !runGitQuery(args, ['rev-parse', '--verify', '--quiet', `refs/heads/${to}`], process.env)?.trim()) return undefined;
    } else if (to === 'HEAD') return undefined;
    if (to.startsWith('refs/') && !to.startsWith('refs/heads/')) { const other = otherRef(to, false); if (other) others.push(other); continue; }
    targets.push({ remoteUrl: at.remoteUrl, source, branch: to.replace(/^refs\/heads\//u, '') });
  }
  return { targets, others };
}

function githubRepository(remoteUrl: string): string | undefined {
  const match = /(?:github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?$/.exec(remoteUrl.replace(/[?#].*$/, ''));
  return match?.[1];
}

function prSeat(pr: PushOwnershipPr): string | undefined {
  return seatLabelOf(pr.labels);
}

type OwnedPushPr = { repository: string; pr: PushOwnershipPr };

function appendPushOwnerLedger(row: Record<string, unknown>): string | undefined {
  const path = join(elanousStateRoot(), 'git', 'push-owner-guard.jsonl');
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...row })}\n`, { encoding: 'utf8', mode: 0o600 });
    return undefined;
  } catch (error) {
    return `push owner guard audit failed (${error instanceof Error ? error.message : String(error)})`;
  }
}

function appendPushGuardLedger(row: Record<string, unknown>): string | undefined {
  const path = join(elanousStateRoot(), 'git', 'push-guard.jsonl');
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...row })}\n`, { encoding: 'utf8', mode: 0o600 });
    return undefined;
  } catch (error) {
    return `push guard audit failed (${error instanceof Error ? error.message : String(error)})`;
  }
}

function defaultPushRemote(args: string[], currentBranch: string | undefined): string {
  const prefix = globalOptionPrefix(args);
  const config = (key: string) => spawnSync('git', [...prefix, 'config', '--get', key], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
  const keys = currentBranch
    ? [`branch.${currentBranch}.pushRemote`, 'remote.pushDefault', `branch.${currentBranch}.remote`]
    : ['remote.pushDefault'];
  return keys.map(config).find((result) => result.status === 0 && result.stdout.trim())?.stdout.trim() ?? 'origin';
}

function guardPushSafety(args: string[]): PushSafetyGuardResult {
  const inspection = inspectPushCommand(args);
  if (!inspection.isPush || inspection.isHelp) return { blocked: false };

  const cwd = gitCommandCwd(args);
  const seat = callingSeatFromEnv(cwd);
  const currentBranch = runGitQuery(args, ['symbolic-ref', '--quiet', '--short', 'HEAD'], process.env)?.trim() || undefined;
  const needsDryRun = inspection.refspecs.length === 0
    || inspection.pushAll
    || inspection.refspecs.some((spec) => {
      const clean = spec.startsWith('+') ? spec.slice(1) : spec;
      const dest = clean.includes(':') ? clean.slice(clean.indexOf(':') + 1) : clean;
      return dest === 'HEAD';
    });
  let dryRunDestinations: string[] | undefined;
  if (needsDryRun) {
    const remote = inspection.remote ?? defaultPushRemote(args, currentBranch);
    const parsedOptions = parsePushArgs(args).guardOptions;
    const resolved = resolvePushTargets(args, remote, inspection.refspecs, parsedOptions);
    if (resolved) dryRunDestinations = resolved.targets.map((target) => `refs/heads/${target.branch}`);
  }

  const decision = evaluatePushSafety({
    args,
    currentBranch,
    ...(dryRunDestinations ? { dryRunDestinations } : {}),
    env: process.env,
  });
  if (decision.violations.length === 0) return { blocked: false };

  const auditFailure = appendPushGuardLedger({
    seat: seat ?? null,
    verdict: decision.bypassed ? 'bypassed' : 'refused',
    bypassed: decision.bypassed,
    ...(decision.bypassed ? { bypassEnv: PUSH_HUMAN_BYPASS_ENV } : {}),
    branch: currentBranch ?? null,
    remote: inspection.remote ?? null,
    refspecs: inspection.refspecs,
    destinations: decision.destinations,
    violations: decision.violations.map((v) => ({
      kind: v.kind,
      token: v.token,
      ...(v.branch ? { branch: v.branch } : {}),
    })),
    reason: decision.reason ?? 'push guard violated',
  });
  if (auditFailure) {
    return { blocked: true, notice: `${auditFailure} · ${decision.reason ?? 'push guard refused'}` };
  }
  return {
    blocked: !decision.allowed,
    ...(decision.reason ? { notice: decision.reason } : {}),
  };
}

function finalizePendingUncertain(ownership: PushOwnershipDecision): PushOwnershipDecision {
  if (!ownership.pendingUncertain) return ownership;
  const { seat, reason, forceOwner } = ownership.pendingUncertain;
  const auditFailure = appendPushOwnerLedger({
    seat: seat ?? null,
    verdict: 'pass-uncertain',
    reason,
    ...(forceOwner ? { forceOwnerRequested: true } : {}),
  });
  if (forceOwner && auditFailure) return { args: ownership.args, blocked: true, notice: auditFailure };
  return {
    args: ownership.args,
    notice: `push owner guard: ${reason}; proceeding without an ownership verdict${auditFailure ? ` · ${auditFailure}` : ''}`,
  };
}

function guardPushOwnership(args: string[]): PushOwnershipDecision {
  const parsedArgs = parsePushArgs(args);
  const forceOwner = parsedArgs.forceOwner;
  const gitArgs = parsedArgs.args;
  const cwd = gitCommandCwd(args);
  const seat = callingSeatFromEnv(cwd);
  const passUncertain = (reason: string): PushOwnershipDecision => ({
    args: gitArgs,
    pendingUncertain: { seat, reason, forceOwner },
  });
  const supplied = pushPositionals(gitArgs);
  const isAddress = (value: string) => value.includes('://') || /^[^/:]+@[^:]+:/u.test(value) || githubRepository(value) !== undefined;
  const explicitRemote = supplied.length > 0 && (!supplied[0]!.includes(':') || isAddress(supplied[0]!)) ? supplied[0] : undefined;
  const hasRemote = explicitRemote !== undefined;
  const refspecs = hasRemote ? supplied.slice(1) : supplied;
  if (parsedArgs.guardOptions.includes('--repo') || parsedArgs.guardOptions.includes('--exec')) return passUncertain('push option changes repository or receive-pack executable');


  const prefix = globalOptionPrefix(args);
  const branchResult = spawnSync('git', [...prefix, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
  // No current branch (a detached checkout) says nothing about where the push goes: Git and the command still do.
  const currentBranch = branchResult.status === 0 && !branchResult.error ? branchResult.stdout.trim() : '';
  const config = (key: string) => spawnSync('git', [...prefix, 'config', '--get', key], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
  const defaultRemote = [
    ...(currentBranch ? [`branch.${currentBranch}.pushRemote`] : []), 'remote.pushDefault', ...(currentBranch ? [`branch.${currentBranch}.remote`] : []),
  ].map(config).find((result) => result.status === 0 && result.stdout.trim())?.stdout.trim() ?? 'origin';
  const remote = explicitRemote ?? defaultRemote;
  const urls = spawnSync('git', [...prefix, 'remote', 'get-url', '--push', '--all', remote], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
  const resolvedUrls = urls.status === 0 && !urls.error;
  const called = remote === defaultRemote ? `default remote ${remote}` : 'the named remote'; // an address may hold a login
  if (!resolvedUrls && !isAddress(remote)) return passUncertain(`${called} could not be resolved`);
  const pushUrls = resolvedUrls ? urls.stdout.split(/\r?\n/).map((url) => url.trim()).filter(Boolean) : [remote];
  if (pushUrls.length !== 1) return passUncertain(`${called} has ${pushUrls.length} push destinations`);
  if (!githubRepository(pushUrls[0]!)) return passUncertain(`${remote === defaultRemote ? 'default remote' : called} is not a GitHub repository`);
  const asked = askPushTargets(args, remote, refspecs, parsedArgs.guardOptions);
  const resolved = asked.why === undefined ? asked : namedPushTargets(args, refspecs, parsedArgs.guardOptions,
    { remoteUrl: pushUrls[0]!, currentBranch, mapped: config(`remote.${remote}.push`).stdout.trim() !== '' });
  if (!resolved) {
    if (parsedArgs.dryRun) return passUncertain('Git did not report any push destination');
    // Nobody can say whose branch this is: it was let through once onto another seat's branch (12-28). --force-owner needs a named branch too.
    const auditFailure = appendPushOwnerLedger({ seat: seat ?? null, verdict: 'unknown-destination-refused', reason: asked.why, ...(forceOwner ? { forceOwnerRequested: true } : {}) });
    return { args: gitArgs, blocked: true, notice: `push refused: it is not known which branch this push goes to (${asked.why}). Name the branch and push again: eln git push ${isAddress(remote) ? '<remote>' : remote} HEAD:refs/heads/<branch>${auditFailure ? ` · audit write failed: ${auditFailure}` : ''}` };
  }
  if (resolved.targets.length + resolved.others.length === 0) return passUncertain('the push names no branch or tag to update');
  const repository = githubRepository(pushUrls[0]!);
  if (!repository || resolved.targets.some((target) => githubRepository(target.remoteUrl)?.toLowerCase() !== repository.toLowerCase())) {
    return passUncertain('push destinations do not match the configured GitHub remote');
  }

  const found: OwnedPushPr[] = [];
  const judge = (noAnswer?: string): PushOwnershipDecision => {
    const uniquePrs = [...new Map(found.map((row) => [`${row.repository}#${row.pr.number}`, row])).values()];
    // SEAT-FOREIGN-PR-PUSH-GUARD (OP #134088): 가지 접두어·PR 작성 자리 ↔ 호출 자리 대조 —
    // 남의 PR 가지/가지 접두어는 경고가 아니라 **거부**다. 주인 위임(delegates:<호출자리>)
    // 라벨과 `--force-owner` 만 명시적 우회다(감사 행과 함께).
    const refusals: { branch: string; ownerSeat: string | undefined; reason: string; what?: OtherRef['what'] }[] = [];
    for (const target of [...resolved.targets, ...resolved.others]) {
      const what = 'what' in target ? target.what : undefined;
      const onBranch = what === 'tag' ? [] : uniquePrs.filter(({ pr }) => pr.headRefName === target.branch);
      const ownerSeats = [...new Set(onBranch.map(({ pr }) => prSeat(pr)).filter((value): value is string => value !== undefined))];
      const delegatedTo = onBranch.flatMap(({ pr }) => delegatedSeatsOf(pr.labels));
      const labelled = ownerSeats.length === 1 ? ownerSeats[0] : undefined, ownerSeat = labelled ?? seatOfRefName(target.branch);
      const decision = decidePushSeatOwnership({ callingSeat: seat, branch: target.branch, ownerSeat: labelled, delegatedTo });
      // A prefix that no seat has (`fix/…`) refuses only where it always did: a branch update to the usual remote, judged with GitHub's answer.
      const usual = !what && !noAnswer && currentBranch !== '' && remote === defaultRemote;
      if (decision.kind === 'refuse' && (usual || ownerSeat)) refusals.push({ branch: target.branch, ownerSeat, reason: decision.reason, ...(what ? { what } : {}) });
    }
    if (refusals.length > 0) {
      const primary = refusals[0]!;
      const row = { seat: seat ?? null, verdict: forceOwner ? 'foreign-owner-forced' : 'foreign-owner-refused',
        PR: uniquePrs.map(({ repository: prRepository, pr }) => ({ repository: prRepository, number: pr.number, branch: pr.headRefName ?? null, seat: prSeat(pr) ?? null })),
        targets: [...resolved.targets, ...resolved.others].map(({ branch }) => ({ repository, branch })),
        reason: refusals.map((refusal) => refusal.reason).join('; '),
        ...(parsedArgs.unsupportedOption ? { unsupportedOption: parsedArgs.unsupportedOption } : {}),
        ...(forceOwner ? { forceOwnerRequested: true } : {}) };
      const auditFailure = appendPushOwnerLedger(row);
      if (forceOwner) {
        if (auditFailure) return { args: gitArgs, blocked: true, notice: auditFailure };
        return { args: gitArgs, notice: `push owner guard: --force-owner override recorded (${refusals.map((refusal) => refusal.reason).join('; ')})` };
      }
      return { args: gitArgs, blocked: true, notice: `${foreignPushRefusal({ callingSeat: seat, branch: primary.branch, ownerSeat: primary.ownerSeat, what: primary.what })} · ${refusals.map((refusal) => refusal.reason).join('; ')}${auditFailure ? ` · audit write failed: ${auditFailure}` : ''}` };
    }
    if (noAnswer) return passUncertain(noAnswer);
    if (forceOwner) {
      const auditFailure = appendPushOwnerLedger({
        seat: seat ?? null, verdict: 'force-owner', PR: uniquePrs.map(({ repository: prRepository, pr }) => ({ repository: prRepository, number: pr.number })),
        targets: resolved.targets.map(({ branch }) => ({ repository, branch })), reason: '--force-owner',
      });
      return auditFailure ? { args: gitArgs, blocked: true, notice: auditFailure } : { args: gitArgs };
    }
    if (uniquePrs.some(({ pr }) => !seat || !prSeat(pr))) return passUncertain('open PR or caller seat ownership is unknown');
    return { args: gitArgs };
  };
  // Without GitHub the names still speak: our own branch goes, a branch named after another seat does not.
  const repositoryResult = spawnSync('gh', ['api', `repos/${repository}`], { cwd, encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
  if (repositoryResult.status !== 0 || repositoryResult.error) return judge(`GitHub repository metadata unavailable for ${repository}`);
  let parentRepository: string | undefined;
  try {
    const metadata = JSON.parse(repositoryResult.stdout) as { parent?: { full_name?: unknown } };
    const parent = metadata.parent?.full_name;
    if (typeof parent === 'string' && parent && parent !== repository) parentRepository = parent;
  } catch { return judge(`GitHub repository metadata unreadable for ${repository}`); }
  const headOwner = repository.split('/')[0]!;
  for (const target of [...resolved.targets, ...resolved.others.filter((other) => other.what === 'deletion')]) for (const baseRepository of [...new Set([...(parentRepository ? [parentRepository] : []), repository])]) {
    const response = spawnSync('gh', ['api', '--method', 'GET', `repos/${baseRepository}/pulls`, '-f', 'state=open', '-f', `head=${headOwner}:${target.branch}`, '-f', 'per_page=100'], {
      cwd, encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    if (response.status !== 0 || response.error) return judge(`open PR lookup failed for ${baseRepository} ${target.branch}`);
    try {
      const parsed: unknown = JSON.parse(response.stdout);
      if (!Array.isArray(parsed)) throw new Error('expected PR list');
      for (const item of parsed) {
        if (item === null || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        const head = row.head && typeof row.head === 'object' ? row.head as Record<string, unknown> : undefined;
        const headRepo = head?.repo && typeof head.repo === 'object' ? head.repo as Record<string, unknown> : undefined;
        const owner = headRepo?.owner && typeof headRepo.owner === 'object' ? headRepo.owner as Record<string, unknown> : undefined;
        const labels = Array.isArray(row.labels) ? row.labels.filter((label): label is { name?: string } => label !== null && typeof label === 'object') : [];
        if (typeof row.number !== 'number' || head?.ref !== target.branch
          || typeof owner?.login !== 'string' || owner.login.toLowerCase() !== headOwner.toLowerCase()) continue;
        if (typeof headRepo?.full_name !== 'string' || !headRepo.full_name) return judge(`open PR head repository unavailable for ${baseRepository} ${target.branch}`);
        if (headRepo.full_name.toLowerCase() !== repository.toLowerCase()) continue;
        found.push({ repository: baseRepository, pr: {
          number: row.number, headRefName: target.branch, headRepositoryOwner: { login: headOwner },
          headRepositoryFullName: headRepo.full_name,
          body: typeof row.body === 'string' ? row.body : '', labels,
        } });
      }
    } catch { return judge(`open PR lookup unreadable for ${baseRepository} ${target.branch}`); }
  }
  return judge();
}

/** Execute git through the git-fs retry gateway and append a pipe-visible outcome.
 *  ⚠️ 무손실 실행(리뷰 must-fix MF-234e0b53): `maxBuffer: Infinity` 로 기본 1MB 한도의 truncation 을
 *  없애고, `encoding` 을 지정하지 않아 stdout/stderr 를 **Buffer 원본 그대로** 받는다. utf8 로 디코딩하면
 *  유효하지 않은 바이트가 U+FFFD 로 변형되므로(관측: `[239,191,189,…]`), 디코딩·재조합 없이 원 바이트를
 *  그대로 통과시킨다. 재시도 관문(`runGitWithRetry`)은 동기 계약이라 청크 스트리밍과 양립하지 않는다 —
 *  스트리밍하면 재시도 시 이미 내보낸 바이트가 중복된다. ⇒ 동기 버퍼링 + 무손실 통과가 올바른 화해다. */
function isDeleteOnlyPushRefspec(args: string[]): boolean {
  const parsed = parsePushArgs(args);
  const supplied = pushPositionals(parsed.args);
  if (supplied.length === 0) return false;
  const refspecs = supplied[0]!.includes(':') ? supplied : supplied.slice(1);
  return refspecs.length > 0 && refspecs.every((refspec) => refspec.startsWith(':'));
}

export function runGitCli(args: string[]): void {
  const startedAt = performance.now();
  const subcommand = gitSubcommand(args);
  // The synchronous child currently has an empty stdin. Fail closed instead of
  // allowing attribution trailers to turn an empty message into a valid commit.
  if (subcommand === 'commit' && commitReadsStdin(args)) {
    writeCliStderr({ source: 'git', exitCode: 1, raw: Buffer.from('[git] commit FAILED rc=1: stdin commit messages are not supported; use -F <file> or -m <message>\n') });
    process.exitCode = 1;
    return;
  }
  // ⛔ 실행 «전» 스냅샷 — 이 명령이 마커를 남길 수 있는 종류일 때만 잰다(무관한 명령엔 비용 0).
  const probesForRun = SUBCOMMAND_PROBES[subcommand];
  const probesBefore = probesForRun ? probeSnapshot(args, probesForRun, process.env) : undefined;
  const stderrChunks: Buffer[] = [];
  if (HELP_ARGUMENTS.has(args[0] ?? '')) {
    if (hasCliStderrSink()) stderrChunks.push(Buffer.from(HELP_GUIDANCE));
    else process.stderr.write(HELP_GUIDANCE);
  }
  let attempts = 0;
  let rawStdout: Buffer = Buffer.alloc(0);
  let rawStderr: Buffer = Buffer.alloc(0);
  let pinnedHookState: PrePushHookState | undefined;
  let pushHookCheckArgs: string[] | undefined;
  const runner: GitRunner = (gitArgs) => {
    attempts++;
    if (pinnedHookState && pushHookCheckArgs
      && !samePrePushHookState(pinnedHookState, prePushHookState(pushHookCheckArgs))) {
      const refusal = 'push source pin refused: pre-push hook state changed before git push';
      rawStderr = Buffer.from(`${refusal}\n`);
      return { status: 1, stdout: '', stderr: refusal };
    }

    const command = spawnSync('git', gitArgs, { maxBuffer: Infinity });
    rawStdout = asBuffer(command.stdout);
    rawStderr = asBuffer(command.stderr);
    // 문자열은 재시도 관문의 transient 판정(락 문구 매칭)에만 쓰고, 출력에는 절대 쓰지 않는다.
    return {
      status: command.status,
      signal: command.signal,
      ...(command.error ? { errorCode: (command.error as NodeJS.ErrnoException).code } : {}),
      stdout: rawStdout.toString('utf8'),
      stderr: rawStderr.toString('utf8'),
    };
  };
  const attributedArgs = subcommand === 'commit'
    ? injectCommitTrailersIntoArgs(args, resolveAuthorFingerprint({ cwd: process.cwd(), env: process.env }))
    : args;
  const rawOwnership = subcommand === 'push' ? guardPushOwnership(attributedArgs) : { args: attributedArgs };
  const pushSafety = subcommand === 'push' && !rawOwnership.blocked ? guardPushSafety(rawOwnership.args) : { blocked: false };
  const ownership = pushSafety.blocked ? rawOwnership : finalizePendingUncertain(rawOwnership);
  const pushSafetyBlocked = pushSafety.blocked;
  const pushSafetyNotice = pushSafety.notice;
  const dryRun = subcommand === 'push' && parsePushArgs(ownership.args).dryRun;
  let pushAttributionBlocked = false;
  let pushAttributionNotice: string | undefined;
  if (subcommand === 'push' && !ownership.blocked && !pushSafetyBlocked && !dryRun && !args.some((a) => a === '--delete' || a === '-d' || a === '--help' || a === '-h')) {
    const headBody = runGitQuery(ownership.args, ['log', '-1', '--format=%B'], process.env);
    if (headBody !== undefined && headBody.trim().length > 0) {
      const decision = evaluatePushAttribution(headBody, Date.now());
      if (!decision.allowed) {
        pushAttributionBlocked = true;
        pushAttributionNotice = decision.message ?? 'push refused: missing author attribution trailers';
      } else if (decision.warn && decision.message) {
        pushAttributionNotice = decision.message;
      }
    }
  }
  let pushRatchetBlocked = false;
  let pushRatchetNotice: string | undefined;
  if (
    subcommand === 'push'
    && !ownership.blocked
    && !pushSafetyBlocked
    && !pushAttributionBlocked
    && !dryRun && !args.some((a) => a === '--delete' || a === '-d' || a === '--help' || a === '-h')
    && !isDeleteOnlyPushRefspec(ownership.args)
  ) {
    const repoRoot = runGitQuery(ownership.args, ['rev-parse', '--show-toplevel'], process.env)?.trim()
      || gitCommandCwd(ownership.args);
    const { runPushRatchetPreflight } = createRequire(import.meta.url)('./ratchet-preflight.js') as typeof import('./ratchet-preflight.js');
    const preflight = runPushRatchetPreflight(repoRoot);
    if (preflight.warning) stderrChunks.push(Buffer.from(preflight.warning + "\n"));
    if (!preflight.ok) {
      pushRatchetBlocked = true;
      pushRatchetNotice = preflight.message ?? 'push refused by ratchet-preflight';
      debug.log('git.cli', 'ratchet-preflight-refused', {
        repoRoot,
        violationCount: preflight.violations.length,
        violations: preflight.violations.slice(0, 12),
      });
    }
  }
  const pushAllowed = subcommand === 'push' && !ownership.blocked && !pushSafetyBlocked && !pushAttributionBlocked && !pushRatchetBlocked;
  const pushTarget = pushAllowed && !dryRun ? preparePushVerification(ownership.args) : undefined;
  const shortReadback = pushAllowed && !dryRun ? prepareShortPushReadback(ownership.args) : undefined;
  const sourcePin: { args: string[]; error?: string; hookState?: PrePushHookState } = pushAllowed && !dryRun
    ? pinPushSource(ownership.args, pushTarget) : { args: ownership.args };
  pinnedHookState = sourcePin.hookState;
  pushHookCheckArgs = sourcePin.hookState ? ownership.args : undefined;
  const sourcePinError = sourcePin.error;
  const result = ownership.blocked
    ? { status: 1, stdout: '', stderr: ownership.notice ?? 'push refused by owner guard' }
    : pushSafetyBlocked
      ? { status: 1, stdout: '', stderr: pushSafetyNotice ?? 'push guard refused' }
      : pushAttributionBlocked
        ? { status: 1, stdout: '', stderr: pushAttributionNotice ?? 'push refused by attribution guard' }
        : pushRatchetBlocked
          ? { status: 1, stdout: '', stderr: pushRatchetNotice ?? 'push refused by ratchet-preflight' }
          : sourcePinError ? { status: 1, stdout: '', stderr: sourcePinError }
            : runGitWithRetry(sourcePin.args, runner);
  if ((subcommand === 'push' && !pushAllowed) || sourcePinError) rawStderr = Buffer.from(`${result.stderr}\n`);
  else {
    if (ownership.notice) stderrChunks.push(Buffer.from(`${ownership.notice}\n`));
    if (pushSafetyNotice) stderrChunks.push(Buffer.from(`${pushSafetyNotice}\n`));
    if (pushAttributionNotice) stderrChunks.push(Buffer.from(`[git] ${pushAttributionNotice}\n`));
  }

  if (rawStdout.length) process.stdout.write(rawStdout);
  if (rawStderr.length) stderrChunks.push(rawStderr);

  // ⛔⭐⭐⭐⭐⭐ **상태 줄은 `stderr` 로 나간다** — 2026-08-09 정정(라이브에서 «둘이» 밟았다).
  //   초판은 stdout 에 썼다. 그러면 ***산출을 값으로 쓰는 모든 소비자가 깨진다***:
  //     `$(elanous git rev-parse HEAD)` → SHA ⊕ 상태 줄 «두 줄» (실측)
  //     `elanous gh … --json | jq`      → `jq: parse error` (실측 · `[S]` 가 밟았다)
  //   ⭐ 그리고 stderr 가 «파이프 생존»을 더 잘 준다 — 파이프는 stdout «만» 나르므로
  //     `… | jq` 를 해도 상태 줄은 ***사람 화면에 그대로 남는다***. 목적이 더 잘 달성된다.
  //   ⛔ 대신 `2>/dev/null` 이면 안 보인다 — 그건 「stderr 를 버리겠다」는 «명시적 선택»이고
  //     `git`·`gh` 자신의 오류도 똑같이 사라지므로 일관된다.
  //   ⇒ 📌 stdout 은 이제 ***원 바이트 그대로만*** 나간다(separator 도 안 붙인다).
  const endsWithoutLf = (buf: Buffer): boolean => buf.length > 0 && buf[buf.length - 1] !== LF;
  if (endsWithoutLf(rawStderr)) stderrChunks.push(Buffer.from('\n'));

  const initialExitCode = result.status ?? 1;
  const caseMismatch = pushAllowed && initialExitCode !== 0 ? pushBranchCaseMismatch(ownership.args) : undefined;
  if (caseMismatch) stderrChunks.push(Buffer.from(`[git] ${caseMismatch}\n`));
  const pushVerification = pushAllowed && !dryRun && initialExitCode !== 0 && !sourcePinError && !caseMismatch
    ? verifyPushAfterFailure(pushTarget, args)
    : undefined;
  const readback = initialExitCode === 0 && shortReadback
    ? readPushedRef(shortReadback, globalOptionPrefix(ownership.args))
    : undefined;
  const exitCode = pushVerification?.primaryOutcome === 'CONFIRMED_APPLIED' ? 0
    : readback?.primaryOutcome === 'UNCONFIRMED' ? 1 : initialExitCode;
  const leftKind = exitCode !== 0 && probesForRun
    ? newlyLeftState(probesBefore, probeSnapshot(args, probesForRun, process.env))
    : undefined;
  // ⛔ 「무엇이 중단됐나」(kind)와 「충돌인가」(unmerged)는 «다른 물음»이다 — 둘을 합쳐 적지 않는다.
  const leftReason = leftKind
    ? `${leftKind}-${hasUnmergedPaths(args, process.env) ? 'conflict' : 'in-progress'}`
    : undefined;
  if (exitCode !== 0 && !result.stderr.trim() && !caseMismatch && !leftReason && !readback?.reason) {
    const reason = result.errorCode ? `Could not run Git (${result.errorCode})`
      : result.signal ? `Git terminated by ${result.signal}`
        : 'Git exited without a diagnostic';
    stderrChunks.push(Buffer.from(`[git] ${reason}\n`));
  }
  stderrChunks.push(Buffer.from(pushVerification
    ? `${pushPartialOutcomeLine(pushVerification, exitCode)}\n`
    : `[git] ${subcommand}${dryRun ? ' dry-run' : ''} ${exitCode === 0 ? 'ok' : 'FAILED'} rc=${exitCode}`
      + (readback ? ` verification=ls-remote ref=${readback.ref}${readback.reason ? ` reason=${readback.reason}` : ''}` : '')
      + (leftReason ? ` worktree-changed=yes reason=${leftReason}` : '')
      + '\n'));
  writeCliStderr({ source: 'git', exitCode, raw: Buffer.concat(stderrChunks) });
  process.exitCode = exitCode;
  if (pushVerification) {
    debug.log('git.cli', 'partial-outcome', {
      subcommand,
      exitCode,
      primaryOutcome: pushVerification.primaryOutcome,
      ...(pushVerification.ref ? { ref: pushVerification.ref } : {}),
      ...(pushVerification.expectedSha ? { expectedSha: pushVerification.expectedSha } : {}),
      ...(pushVerification.observedSha ? { observedSha: pushVerification.observedSha } : {}),
      verification: pushVerification.verification,
      ...(pushVerification.reason ? { reason: pushVerification.reason } : {}),
    });
  }
  debug.log('git.cli', 'completed', {
    subcommand,
    exitCode,
    ok: exitCode === 0,
    ...(leftReason ? { worktreeChanged: true, worktreeChangedReason: leftReason } : {}),
    durationMs: Math.round(performance.now() - startedAt),
    lockRetryCount: Math.max(0, attempts - 1),
    measurementScope: 'wrapper-numerator-only; raw shell git and PATH/hook denominator are out of scope',
  });
}
