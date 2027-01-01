import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createInstantAppStore, isInstantSlug } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { createAppRunLog } from '../nexus/apps/app-run-log.js';
import { safeText } from '../app-run/redact.js';
import { getSecretAsync, listSecretIdsAsync } from '../nexus/config/secrets/index.js';
import { parseAppManifest } from '../nexus/apps/app-contract.js';
import { macAppSandboxProfile } from '../nexus/apps/app-service-runtime.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import type { AppCardSources } from './list.js';

export const ELANOUS_MANAGED_REPO_MARKER = '.elanous-managed';
export const DEFAULT_BUILD_TIMEOUT_MS = 30_000; // not-policy: the longest one build step of a small app may take; the route gives no other value
/** The file in the app's own `.git` that holds the hook's key. The hook sends it; nothing else knows it. */
export const COMMIT_KEY_FILE = 'elanous-commit-key';
export const COMMIT_KEY_HEADER = 'x-elanous-commit-key';
const GIT_TIMEOUT_MS = 20_000; // not-policy: a local git init or checkout of one app
const MAX_OUTPUT_CHARS = 1024 * 1024; // not-policy: what one step may say into the build log

interface Ran { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly timedOut: boolean; readonly failed?: string }

/** Run one program without holding the service: the request that asked for a build does not stop
 *  Elanous for the person. At the time limit the program's whole group is ended. */
function runProc(cmd: string, args: readonly string[], options: { readonly cwd: string; readonly timeoutMs: number }): Promise<Ran> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, [...args], { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (error) {
      resolve({ status: null, stdout: '', stderr: '', timedOut: false, failed: String(error) });
      return;
    }
    let stdout = '', stderr = '', timedOut = false, done = false;
    const endGroup = (): void => {
      // the group, by the exact pid of the program we started: nothing of it may outlive the limit
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    };
    // the step's time limit: after it the build is over, whatever the step still does
    const timer = setTimeout(() => { timedOut = true; endGroup(); }, options.timeoutMs);
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (piece: string) => { if (stdout.length < MAX_OUTPUT_CHARS) stdout += piece; });
    child.stderr?.on('data', (piece: string) => { if (stderr.length < MAX_OUTPUT_CHARS) stderr += piece; });
    const finish = (status: number | null, failed?: string): void => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ status, stdout: stdout.slice(0, MAX_OUTPUT_CHARS), stderr: stderr.slice(0, MAX_OUTPUT_CHARS), timedOut, ...(failed ? { failed } : {}) });
    };
    child.on('error', (error) => finish(null, String(error)));
    child.on('close', (code) => finish(code));
  });
}

/** A link in `dir` (at any depth) that points outside it, or to nothing: its path from `dir`. null = none.
 *  A commit may hold `index.html` as a link to any file of this computer; read through it, that
 *  file's content would become the preview. */
export function linkLeaving(dir: string): string | null {
  const root = realpathSync(dir);
  const walk = (folder: string): string | null => {
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        let target: string;
        try { target = realpathSync(full); } catch { return relative(root, full); }
        const rel = relative(root, target);
        if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) return relative(root, full);
        continue; // a link that stays inside is not followed: its target is walked at its own place
      }
      if (stat.isDirectory()) { const found = walk(full); if (found) return found; }
    }
    return null;
  };
  return walk(root);
}

/** The hook's key of an app's own folder, made when Elanous makes the folder. */
export function readCommitKey(repoDir: string): string | null {
  try {
    const file = join(repoDir, '.git', COMMIT_KEY_FILE);
    if (lstatSync(file).isSymbolicLink()) return null;
    const key = readFileSync(file, 'utf8').trim();
    return /^[0-9a-f]{64}$/u.test(key) ? key : null;
  } catch { return null; }
}

/** True when `offered` is this folder's hook key. */
export function commitKeyMatches(repoDir: string, offered: string | null): boolean {
  const key = readCommitKey(repoDir);
  if (!key || !offered || offered.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(offered), Buffer.from(key));
}

function writeCommitKey(repoDir: string): void {
  const file = join(repoDir, '.git', COMMIT_KEY_FILE);
  if (readCommitKey(repoDir)) return;
  writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export interface CreateAppGitRepoOptions {
  readonly repoDir: string;
  readonly notifyUrl: string;
  readonly mainBranch?: string;
  /** Commit the initial files before installing the hook. Only used for a newly created folder. */
  readonly initialCommit?: boolean;
}

export interface CreateAppGitRepoResult {
  readonly created: boolean;
  readonly hookInstalled: boolean;
  readonly hookPath: string;
  readonly mainBranch: string;
}

export interface AppCommitCheckResult {
  readonly ok: boolean;
  readonly log: string;
  readonly html?: string;
}

export interface AppCommitBuildInput {
  readonly appId: string;
  readonly slug: string;
  readonly repoDir: string;
  readonly branch: string;
  readonly mainBranch: string;
  readonly commitSha: string;
  readonly timeoutMs: number;
}

export interface AppCommitBuildRecord {
  readonly appId: string;
  readonly slug: string;
  readonly versionId: string;
  readonly branch: string;
  readonly branchSlug?: string;
  readonly mainBranch: string;
  readonly commitSha: string;
  readonly status: 'preview' | 'failed';
  readonly published: false;
  readonly previewAddress: string | null;
  readonly buildLogRunId: string;
  readonly buildLog: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
}

export interface OnAppCommitInput {
  readonly appId: string;
  readonly repoDir: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly mainBranch?: string;
  readonly buildTimeoutMs?: number;
  readonly origin?: string;
  readonly buildCommit?: (input: AppCommitBuildInput) => Promise<AppCommitCheckResult> | AppCommitCheckResult;
}

export function isElanousManagedRepo(repoDir: string): boolean {
  return existsSync(join(repoDir, '.git', ELANOUS_MANAGED_REPO_MARKER));
}

export function sanitizeBranchSlug(branch: string): string {
  const cleaned = branch
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48);
  return cleaned || 'branch';
}

function assertLoopbackNotifyUrl(notifyUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(notifyUrl);
  } catch {
    throw new Error(`Invalid local commit notify URL: ${notifyUrl}`);
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
    throw new Error(`Local commit notify URL must be plain http:// without credentials: ${notifyUrl}`);
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new Error(`Local commit notify URL must target loopback: ${notifyUrl}`);
  }
  if (/[\r\n\x00'"]/u.test(parsed.href)) {
    throw new Error('Local commit notify URL contains invalid characters');
  }
  return parsed.href;
}

export function buildPostCommitHookScript(notifyUrl: string): string {
  const safeUrl = assertLoopbackNotifyUrl(notifyUrl);
  return [
    '#!/bin/sh',
    '# Elanous app post-commit hook: tells the local server about a new commit.',
    'set -eu',
    `URL="\${ELANOUS_APP_COMMIT_URL:-${safeUrl}}"`,
    'BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || printf \'HEAD\')"',
    'SAFE_BRANCH="$(printf \'%s\' "$BRANCH" | tr -d \'"\\\\\\n\\r\')"',
    'SHA="$(git rev-parse HEAD 2>/dev/null || printf \'\')"',
    `KEY="$(cat "$(git rev-parse --git-dir)/${COMMIT_KEY_FILE}" 2>/dev/null || printf '')"`,
    'if [ -n "$URL" ] && [ -n "$SHA" ] && command -v curl >/dev/null 2>&1; then',
    `  curl -fsS --connect-timeout 2 --max-time 10 -X POST -H "content-type: application/json" -H "${COMMIT_KEY_HEADER}: $KEY" \\`,
    '    -d "{\\"branch\\":\\"$SAFE_BRANCH\\",\\"commitSha\\":\\"$SHA\\"}" \\',
    '    "$URL" >/dev/null 2>&1 || true',
    'fi',
    '',
  ].join('\n');
}

/**
 * Creates an app's local git repository and installs the post-commit hook.
 * Never installs a hook in a repository that Elanous did not create.
 */
export async function createAppGitRepo(options: CreateAppGitRepoOptions): Promise<CreateAppGitRepoResult> {
  const mainBranch = options.mainBranch?.trim() || 'main';
  const hookPath = join(options.repoDir, '.git', 'hooks', 'post-commit');
  const gitDir = join(options.repoDir, '.git');

  if (existsSync(gitDir)) {
    if (!isElanousManagedRepo(options.repoDir)) {
      return { created: false, hookInstalled: false, hookPath, mainBranch };
    }
    mkdirSync(dirname(hookPath), { recursive: true, mode: 0o700 });
    writeCommitKey(options.repoDir);
    writeFileSync(hookPath, buildPostCommitHookScript(options.notifyUrl), { mode: 0o755 });
    chmodSync(hookPath, 0o755);
    return { created: false, hookInstalled: true, hookPath, mainBranch };
  }

  mkdirSync(options.repoDir, { recursive: true, mode: 0o700 });
  const init = await runProc('git', ['init', '-q', '-b', mainBranch], { cwd: options.repoDir, timeoutMs: GIT_TIMEOUT_MS });
  if (init.status !== 0) {
    throw new Error(`git init failed in ${options.repoDir}: ${init.failed || init.stderr || init.stdout || (init.timedOut ? 'timed out' : 'unknown error')}`);
  }
  writeFileSync(join(gitDir, ELANOUS_MANAGED_REPO_MARKER), 'schema: 1\ncreatedBy: elanous\n', { mode: 0o600 });
  if (options.initialCommit) {
    const add = await runProc('git', ['add', '--', '.'], { cwd: options.repoDir, timeoutMs: GIT_TIMEOUT_MS });
    if (add.status !== 0) throw new Error(`git add failed: ${add.failed || add.stderr || add.stdout || 'unknown error'}`);
    const commit = await runProc('git', ['-c', 'user.name=Elanous', '-c', 'user.email=elanous@localhost', 'commit', '-q', '-m', 'Initial app'], { cwd: options.repoDir, timeoutMs: GIT_TIMEOUT_MS });
    if (commit.status !== 0) throw new Error(`git commit failed: ${commit.failed || commit.stderr || commit.stdout || 'unknown error'}`);
  }
  writeCommitKey(options.repoDir);
  mkdirSync(dirname(hookPath), { recursive: true, mode: 0o700 });
  writeFileSync(hookPath, buildPostCommitHookScript(options.notifyUrl), { mode: 0o755 });
  chmodSync(hookPath, 0o755);
  return { created: true, hookInstalled: true, hookPath, mainBranch };
}

/** Installs or updates the post-commit hook only if Elanous created the repository. */
export function installAppCommitHook(repoDir: string, notifyUrl: string): string {
  if (!isElanousManagedRepo(repoDir)) {
    throw new Error('Cannot install hook in a repository Elanous did not create');
  }
  const hookPath = join(repoDir, '.git', 'hooks', 'post-commit');
  mkdirSync(dirname(hookPath), { recursive: true, mode: 0o700 });
  writeCommitKey(repoDir);
  writeFileSync(hookPath, buildPostCommitHookScript(notifyUrl), { mode: 0o755 });
  chmodSync(hookPath, 0o755);
  return hookPath;
}

export function previewAddressForCommit(input: {
  readonly appSlug: string;
  readonly versionId: string;
  readonly branch: string;
  readonly mainBranch: string;
}): string {
  const base = `/app/apps/run/?app=${encodeURIComponent(input.appSlug)}`;
  if (input.branch === input.mainBranch) {
    return `${base}&version=${encodeURIComponent(input.versionId)}`;
  }
  const branchSlug = sanitizeBranchSlug(input.branch);
  return `${base}&branch=${encodeURIComponent(branchSlug)}&version=${encodeURIComponent(input.versionId)}`;
}

function buildRecordsFile(root: string, slug: string): string {
  return join(root, 'app-commit-builds', `${slug}.json`);
}

export function readAppCommitBuilds(root: string, slug: string): readonly AppCommitBuildRecord[] {
  const file = buildRecordsFile(root, slug);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(parsed) ? parsed as AppCommitBuildRecord[] : [];
  } catch {
    return [];
  }
}

function writeAppCommitBuilds(root: string, slug: string, records: readonly AppCommitBuildRecord[]): void {
  const file = buildRecordsFile(root, slug);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Why a step of the commit's own package.json did not run. Said to the person in the build log. */
export const STEP_NOT_RUN_NO_CLOSED_PLACE = 'Not run: this computer has no closed place for an app\'s own build code. Nothing of the commit was executed.';
export const STEP_NOT_RUN_FORM = 'Not run: a build or check step may only be «bun <file of the app>». Other programs cannot run in the closed place, so nothing was executed.';

// The one form that can run closed: Bun itself with a file of the commit. The closed place lets no
// second program start, so `sh`, `npm`, `vite` and the like have no way to run there.
const CLOSED_STEP = /^bun(?:\s+run)?\s+((?:\.\/)?[\w][\w./-]*\.[cm]?[jt]sx?)((?:\s+[\w./=:@,-]+)*)\s*$/u;

export interface ClosedStepResult { readonly ok: boolean; readonly output: string; readonly ran: boolean }

/** Run one step of the committed code in the closed place the app builds already use
 *  (`macAppSandboxProfile`: no network, readable and writable only the scratch folder, no second
 *  process) with an empty environment. Where that place does not exist, or the step is not of
 *  the one form it can hold, nothing runs and the result says so. There is no open way. */
export async function runClosedStep(scratchDir: string, script: string, timeoutMs: number): Promise<ClosedStepResult> {
  const form = CLOSED_STEP.exec(script.trim());
  if (!form || form[1]!.split('/').includes('..')) return { ok: false, output: STEP_NOT_RUN_FORM, ran: false };
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) return { ok: false, output: STEP_NOT_RUN_NO_CLOSED_PLACE, ran: false };
  let home: string, profile: string, runtime: string;
  try {
    // the profile allows the real path only; macOS hands out the /var alias
    home = realpathSync(scratchDir);
    runtime = realpathSync(process.execPath);
    if (!existsSync(join(home, form[1]!))) return { ok: false, output: `Not run: ${form[1]} is not in this commit.`, ran: false };
    profile = macAppSandboxProfile({ readRoot: home, writeRoot: home, wrapper: join(home, 'package.json'), bunBinary: runtime });
  } catch {
    return { ok: false, output: STEP_NOT_RUN_NO_CLOSED_PLACE, ran: false };
  }
  const args = form[2]!.trim() ? form[2]!.trim().split(/\s+/u) : [];
  const res = await runProc('/usr/bin/env', ['-i', `HOME=${home}`, `TMPDIR=${home}`, `TEMP=${home}`, `TMP=${home}`, 'PATH=/usr/bin:/bin',
    '/usr/bin/sandbox-exec', '-p', profile, runtime, form[1]!, ...args], { cwd: home, timeoutMs });
  const output = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
  if (res.failed) return { ok: false, output: [output, res.failed].filter(Boolean).join('\n'), ran: true };
  if (res.timedOut) return { ok: false, output: [output, `Stopped: the step took longer than ${Math.round(timeoutMs / 1000)} s.`].filter(Boolean).join('\n'), ran: true };
  if (/sandbox-exec: (?:sandbox_apply|unbound variable|.*error)/u.test(res.stderr)) return { ok: false, output: STEP_NOT_RUN_NO_CLOSED_PLACE, ran: false };
  return { ok: res.status === 0, output, ran: true };
}

const linkRefusal = (path: string): string => `Not built: «${path}» is a link that leaves the app's folder. A preview is made only from the app's own files.`;

function readCandidateHtml(workDir: string): string | undefined {
  for (const rel of ['out/index.html', 'dist/index.html', 'index.html']) {
    const full = join(workDir, rel);
    if (existsSync(full)) return readFileSync(full, 'utf8');
  }
  return undefined;
}

export async function runDefaultCommitBuild(input: AppCommitBuildInput): Promise<AppCommitCheckResult> {
  const scratchDir = mkdtempSync(join(tmpdir(), 'app-commit-build-'));
  try {
    const checkout = await runProc('git',
      ['--git-dir', join(input.repoDir, '.git'), '--work-tree', scratchDir, 'checkout', '-f', input.commitSha, '--', '.'],
      { cwd: scratchDir, timeoutMs: Math.min(input.timeoutMs, GIT_TIMEOUT_MS) });
    if (checkout.status !== 0) {
      const why = checkout.stderr || checkout.stdout || checkout.failed || '';
      return { ok: false, log: `Failed to checkout commit ${input.commitSha}: ${why.trim()}` };
    }
    const linkedOut = linkLeaving(scratchDir);
    if (linkedOut) return { ok: false, log: linkRefusal(linkedOut) };

    const logs: string[] = [`Building ${input.slug} from ${input.branch} (${input.commitSha.slice(0, 12)})`];
    const pkgPath = join(scratchDir, 'package.json');
    if (existsSync(pkgPath)) {
      let pkg: { scripts?: Record<string, unknown> };
      try {
        pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, unknown> };
      } catch (error) {
        return { ok: false, log: [...logs, `Invalid package.json: ${String(error)}`].join('\n') };
      }
      const buildScript = typeof pkg.scripts?.build === 'string' ? pkg.scripts.build : undefined;
      const checkScript = typeof pkg.scripts?.check === 'string' ? pkg.scripts.check : undefined;
      if (buildScript) {
        const res = await runClosedStep(scratchDir, buildScript, input.timeoutMs);
        logs.push(`$ ${buildScript}`);
        if (res.output) logs.push(res.output);
        if (!res.ok) {
          logs.push(res.ran ? 'Build failed.' : 'Build not run.');
          return { ok: false, log: logs.join('\n') };
        }
      }
      if (checkScript) {
        const res = await runClosedStep(scratchDir, checkScript, input.timeoutMs);
        logs.push(`$ ${checkScript}`);
        if (res.output) logs.push(res.output);
        if (!res.ok) {
          logs.push(res.ran ? 'Checks failed.' : 'Checks not run.');
          return { ok: false, log: logs.join('\n') };
        }
      }
      if (buildScript || checkScript) {
        // a step may have made a link: nothing is read through one that leaves the folder
        const madeLink = linkLeaving(scratchDir);
        if (madeLink) { logs.push(linkRefusal(madeLink)); return { ok: false, log: logs.join('\n') }; }
        const html = readCandidateHtml(scratchDir);
        logs.push('Build and checks passed.');
        return { ok: true, log: logs.join('\n'), ...(html !== undefined ? { html } : {}) };
      }
    }

    const indexPath = join(scratchDir, 'index.html');
    const manifestPath = join(scratchDir, 'app.yaml');
    if (existsSync(manifestPath)) {
      const parsed = parseAppManifest(readFileSync(manifestPath, 'utf8'));
      if (!parsed.ok) {
        const issues = parsed.errors.map(e => `${e.path}: ${e.reason}`).join('; ');
        logs.push(`app.yaml validation failed: ${issues}`);
        return { ok: false, log: logs.join('\n') };
      }
      logs.push(`Validated app.yaml (${parsed.manifest.slug})`);
    }
    if (existsSync(indexPath)) {
      const html = readFileSync(indexPath, 'utf8');
      if (!html.trim() || !/<\/html\s*>\s*$/iu.test(html)) {
        logs.push('Build check failed: index.html must be non-empty and end with </html>.');
        return { ok: false, log: logs.join('\n') };
      }
      logs.push(`Checked index.html (${Buffer.byteLength(html)} bytes): ok`);
      return { ok: true, log: logs.join('\n'), html };
    }

    if (existsSync(manifestPath)) {
      const html = readCandidateHtml(scratchDir);
      return { ok: true, log: logs.join('\n'), ...(html !== undefined ? { html } : {}) };
    }

    logs.push(`Build check failed: no build script, index.html, or app.yaml found in commit ${input.commitSha}.`);
    return { ok: false, log: logs.join('\n') };
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

function parseAppSlug(appId: string): string {
  const slug = appId.startsWith('page:') ? appId.slice(5) : appId.startsWith('hosted:') ? appId.slice(7) : appId;
  if (!isInstantSlug(slug)) throw new Error('Invalid app id');
  return slug;
}

export async function onAppCommit(
  input: OnAppCommitInput,
  sources: AppCardSources,
): Promise<AppCommitBuildRecord> {
  const slug = parseAppSlug(input.appId);
  const branch = input.branch.trim();
  const commitSha = input.commitSha.trim();
  const mainBranch = input.mainBranch?.trim() || 'main';
  const timeoutMs = input.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
  if (!branch) throw new Error('branch is required');
  if (!/^[0-9a-f]{7,64}$/iu.test(commitSha)) throw new Error('valid commitSha is required');
  if (!existsSync(join(input.repoDir, '.git'))) {
    throw new Error(`git repository not found: ${input.repoDir}`);
  }

  mkdirSync(sources.root, { recursive: true, mode: 0o700 });
  const lock = await acquireLockAsync(join(sources.root, `.app-commit-${slug}.lock`), { breakDeadHolder: true });
  try {
    const startedAt = new Date();
    const buildResult = await (input.buildCommit ?? runDefaultCommitBuild)({
      appId: input.appId,
      slug,
      repoDir: input.repoDir,
      branch,
      mainBranch,
      commitSha,
      timeoutMs,
    });
    // An unreadable vault is not evidence that the app has no values to protect.
    const ids = (await listSecretIdsAsync()).filter(id => id.startsWith(`app/${slug}/`));
    const values = await Promise.all(ids.map(async id => {
      const value = await getSecretAsync(id);
      if (value === undefined) throw new Error('app secret changed during build');
      return value;
    }));
    const buildLog = safeText(buildResult.log, values);
    const finishedAt = new Date();
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());

    const instantStore = createInstantAppStore(join(sources.root, 'instant-apps'), instantAppsPolicy());
    const instantApp = instantStore.read(slug);
    const existingBuilds = readAppCommitBuilds(sources.root, slug);

    const maxInstantN = instantApp ? Math.max(0, ...instantApp.versions.map(v => v.n)) : 0;
    const maxBuildN = existingBuilds.reduce((max, item) => {
      const parsed = Number.parseInt(item.versionId.replace(/^v/u, ''), 10);
      return Number.isFinite(parsed) && parsed > max ? parsed : max;
    }, 0);
    let versionNumber = Math.max(maxInstantN, maxBuildN) + 1;
    let versionId = String(versionNumber);

    // Never publish on push/commit: only open a preview when build succeeds.
    if (buildResult.ok && instantApp && buildResult.html) {
      const saved = instantStore.preview(slug, buildResult.html, instantApp.current);
      if (!saved.ok) {
        throw new Error(`Cannot create app preview: ${saved.error}`);
      }
      versionNumber = saved.version;
      versionId = String(saved.version);
    }

    const buildLogRunId = `commit-${versionId}-${createHash('sha256').update(`${commitSha}:${startedAt.toISOString()}`).digest('hex').slice(0, 8)}`;
    const runLog = createAppRunLog({
      root: sources.root,
      ownerId: slug,
      runId: buildLogRunId,
      version: versionId,
      now: () => finishedAt,
    });
    try {
      runLog.append(buildResult.ok ? 'stdout' : 'stderr', buildLog);
      runLog.flush();
    } finally {
      runLog.close();
    }

    const isMain = branch === mainBranch;
    const branchSlug = isMain ? undefined : sanitizeBranchSlug(branch);
    const previewAddress = buildResult.ok
      ? previewAddressForCommit({ appSlug: slug, versionId, branch, mainBranch })
      : null;

    const record: AppCommitBuildRecord = {
      appId: input.appId,
      slug,
      versionId,
      branch,
      ...(branchSlug ? { branchSlug } : {}),
      mainBranch,
      commitSha,
      status: buildResult.ok ? 'preview' : 'failed',
      published: false,
      previewAddress,
      buildLogRunId,
      buildLog,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    };

    writeAppCommitBuilds(sources.root, slug, [...existingBuilds, record]);
    return record;
  } finally {
    lock.release();
  }
}
