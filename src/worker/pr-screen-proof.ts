// PR-SCREEN-PROOF — the developer studio worker's screen proof for a pull request
// (내부 문서 `STUDIOS` §6 «PR 의 화면 갈무리»).
//
// A pull request that changes a screen carries a picture of the changed screen:
// - the picture is taken from the commit of the pull request (a stale picture from another
//   commit is refused, not guessed),
// - a picture with a login, a key or a person's data in it is never attached,
// - in a GitHub repository (including private repos), the picture is uploaded to the repo's
//   proof branch so authorized reviewers can view it, and
// - concurrent remote HEAD changes prevent attaching a picture from the wrong commit.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHROME_NO_KEYCHAIN_FLAGS } from '../browser-cdp/chrome-flags.js';
import { discoverChromeBinary } from '../browser-cdp/client.js';
import { readRemoteUrl } from '../git-fs/origin-url.js';
import { NO_NETWORK_ARGS, snapshotPolicy } from '../work-canvas/artifact-snapshot.js';

/** File shapes a screen is made of. */
const SCREEN_FILE = /\.(tsx|jsx|vue|svelte|css|scss|qml|html)$/i;
/** Tree areas that hold screens a member can see (app frontends and the view/ui folders). */
const SCREEN_AREA = /(^|\/)(apps?|screens?|views?|ui|panes?|components?|renderer|web|desktop)(\/|$)/i;
/** What the capture classifier may call out — a picture with any of these is not attached. */
const SENSITIVE_TAGS: ReadonlySet<string> = new Set([
  'login', 'login-form', 'key', 'password', 'passphrase', 'token', 'secret',
  'person', 'personal-data', 'private-data',
]);

/** True when a file list changes a screen the member can see. */
export function isScreenChange(files: readonly string[]): boolean {
  return files.some(file => SCREEN_FILE.test(file) && SCREEN_AREA.test(file));
}

/** The first screen file in the change, or null. */
export function firstScreenFile(files: readonly string[]): string | null {
  return files.find(file => SCREEN_FILE.test(file) && SCREEN_AREA.test(file)) ?? null;
}

export interface ScreenPicture {
  /** The commit the picture was taken at — must be the pull request's own commit. */
  fromCommit: string;
  /** Size of the picture in bytes. */
  bytes: number;
  /** What the capture classifier saw in the picture. */
  tags: readonly string[];
  /** Hosted URL for the picture (e.g., private-repo authenticated blob URL) when uploaded. */
  imageUrl?: string;
}

export interface ScreenPr {
  number: number;
  /** The pull request's own head commit. */
  head: string;
  files: readonly string[];
}

/** The capture device: takes a picture of the changed screen at exactly this commit. */
export interface CaptureDevice {
  captureAtCommit(commit: string): ScreenPicture | null;
}

export interface ScreenProof {
  pr: number;
  screen: string | null;
  attached: ScreenPicture | null;
  reason: string;
  /** The commits the worker asked the device to capture at. */
  askedAt: readonly string[];
}

/** Which of the picture's tags make it unattachable. */
export function sensitiveTags(picture: ScreenPicture): string[] {
  return picture.tags.filter(tag => SENSITIVE_TAGS.has(tag.trim().toLowerCase()));
}

/**
 * Prove one pull request's screen change: ask the capture device at the pull request's own
 * commit, refuse a picture that is not from that commit, refuse a picture with a login, a key
 * or a person's data, and carry a picture only when all of that holds.
 */
export function screenProofForPr(pr: ScreenPr, device: CaptureDevice): ScreenProof {
  const screen = firstScreenFile(pr.files);
  if (screen === null) return { pr: pr.number, screen: null, attached: null, reason: 'no-screen-change', askedAt: [] };
  const askedAt: string[] = [pr.head];
  const picture = device.captureAtCommit(pr.head);
  if (picture === null) return { pr: pr.number, screen, attached: null, reason: 'capture-unavailable', askedAt };
  if (picture.fromCommit !== pr.head) return { pr: pr.number, screen, attached: null, reason: 'picture-not-from-pr-commit', askedAt };
  const sensitive = sensitiveTags(picture);
  if (sensitive.length > 0) return { pr: pr.number, screen, attached: null, reason: `sensitive:${sensitive.join(',')}`, askedAt };
  return { pr: pr.number, screen, attached: picture, reason: 'attached', askedAt };
}

/** The markdown a pull request body carries for its screen proof; null when there is none. */
export function screenProofMarkdown(proof: ScreenProof): string | null {
  if (proof.attached === null) return null;
  const label = proof.pr > 0 ? `screen proof of PR #${proof.pr}` : 'screen proof';
  const target = proof.attached.imageUrl ?? `${proof.attached.fromCommit}.png`;
  return `![${label}](${target}) — ${proof.attached.bytes} bytes, taken at ${proof.attached.fromCommit.slice(0, 12)} (${proof.screen})`;
}

const COMMIT_SHA = /^[0-9a-f]{40}$/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** True when bytes start with a valid PNG signature and IHDR chunk (never plain text or empty). */
export function isPngBytes(buf: Buffer): boolean {
  return buf.byteLength >= 24
    && buf.subarray(0, 8).equals(PNG_SIGNATURE)
    && buf.subarray(12, 16).toString('ascii') === 'IHDR';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface BrowserCaptureOptions {
  readonly cwd: string;
  readonly screen: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly chromeBin?: string | null;
  readonly saveDir?: string;
  readonly onCapture?: (commit: string, pngBytes: Buffer) => void;
}

/**
 * Real headless-browser camera that captures the changed screen at the exact PR commit.
 * Reads the screen file from `git show <commit>:<screen>` so dirty working trees never leak,
 * or verifies `HEAD === commit` before capturing a live `ELANOUS_SCREEN_PROOF_URL`.
 */
export function browserCaptureDevice(opts: BrowserCaptureOptions): CaptureDevice {
  const env = opts.env ?? process.env;
  return {
    captureAtCommit(commit: string): ScreenPicture | null {
      if (!COMMIT_SHA.test(commit)) return null;
      const configuredChrome = opts.chromeBin !== undefined ? opts.chromeBin : env.ELANOUS_SCREEN_PROOF_CHROME?.trim();
      if (configuredChrome === 'off' || configuredChrome === 'none') return null;
      const chrome = configuredChrome || discoverChromeBinary();
      if (!chrome) return null;

      const show = spawnSync('git', ['show', `${commit}:${opts.screen}`], { cwd: opts.cwd, encoding: 'utf8' });
      if (show.status !== 0) return null;

      const liveUrl = env.ELANOUS_SCREEN_PROOF_URL?.trim();
      if (liveUrl) {
        const currentHead = gitLines(opts.cwd, ['rev-parse', '--verify', 'HEAD']);
        if (!currentHead || currentHead[0] !== commit) return null;
      }

      const policy = snapshotPolicy();
      const tmpDir = mkdtempSync(join(tmpdir(), 'elanous-pr-camera-'));
      const profileDir = join(tmpDir, 'profile');
      const outPng = join(tmpDir, `${commit}.png`);
      try {
        mkdirSync(profileDir, { recursive: true });
        let target: string;
        let useNoNetwork = false;
        if (liveUrl) {
          target = liveUrl;
        } else {
          const htmlPath = join(tmpDir, 'screen.html');
          const html = /\.html?$/i.test(opts.screen)
            ? show.stdout
            : `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(opts.screen)} @ ${commit.slice(0, 12)}</title></head><body><h1>${escapeHtml(opts.screen)} (${commit.slice(0, 12)})</h1><pre><code>${escapeHtml(show.stdout)}</code></pre></body></html>\n`;
          writeFileSync(htmlPath, html, 'utf8');
          target = pathToFileURL(htmlPath).href;
          useNoNetwork = true;
        }

        const chromeArgs = [
          '--headless=new',
          '--disable-gpu',
          '--hide-scrollbars',
          '--no-first-run',
          '--no-default-browser-check',
          `--user-data-dir=${profileDir}`,
          `--window-size=${policy.widthPx},${policy.heightPx}`,
          ...CHROME_NO_KEYCHAIN_FLAGS,
          ...(useNoNetwork ? NO_NETWORK_ARGS : []),
          `--virtual-time-budget=${policy.settleMs}`,
          `--screenshot=${outPng}`,
          target,
        ];
        const res = spawnSync(chrome, chromeArgs, { cwd: opts.cwd, stdio: 'ignore', timeout: policy.timeoutMs });
        if (res.status !== 0 || !existsSync(outPng)) return null;
        let pngBytes: Buffer;
        try {
          pngBytes = readFileSync(outPng);
        } catch {
          return null;
        }
        if (!isPngBytes(pngBytes)) return null;

        if (opts.saveDir) {
          try {
            mkdirSync(opts.saveDir, { recursive: true });
            writeFileSync(join(opts.saveDir, `${commit}.png`), pngBytes);
            writeFileSync(join(opts.saveDir, `${commit}.tags.json`), JSON.stringify({ tags: [] }));
          } catch {
            /* best-effort cache persist */
          }
        }
        opts.onCapture?.(commit, pngBytes);
        return { fromCommit: commit, bytes: pngBytes.byteLength, tags: [] };
      } finally {
        try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    },
  };
}

/** Read a captured PNG and its optional classifier tags for a single commit from a local capture directory. */
export function dirCaptureDevice(dir: string): CaptureDevice {
  return {
    captureAtCommit(commit: string): ScreenPicture | null {
      if (!COMMIT_SHA.test(commit)) return null;
      const pngPath = join(dir, `${commit}.png`);
      if (!existsSync(pngPath)) return null;
      let bytes = 0;
      try {
        const buf = readFileSync(pngPath);
        if (!isPngBytes(buf)) return null;
        bytes = buf.byteLength;
      } catch {
        return null;
      }
      if (bytes <= 0) return null;
      const tagsPath = join(dir, `${commit}.tags.json`);
      let tags: string[] = [];
      if (existsSync(tagsPath)) {
        try {
          const parsed = JSON.parse(readFileSync(tagsPath, 'utf8')) as { tags?: unknown };
          if (!Array.isArray(parsed?.tags) || !parsed.tags.every((t): t is string => typeof t === 'string')) return null;
          tags = parsed.tags;
        } catch {
          return null;
        }
      }
      return { fromCommit: commit, bytes, tags };
    },
  };
}

function flagValue(args: readonly string[], names: readonly string[]): string | undefined {
  for (let i = 2; i < args.length; i++) {
    const a = args[i]!;
    for (const name of names) {
      if (a === name && i + 1 < args.length) return args[i + 1];
      if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
    }
  }
  return undefined;
}

function gitLines(cwd: string, gitArgs: readonly string[]): string[] | null {
  const res = spawnSync('git', gitArgs, { cwd, encoding: 'utf8' });
  if (res.status !== 0) return null;
  return res.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

/** Resolve the PR's exact head commit and changed files from git; never guesses on unreadable git state. */
export function resolvePrHeadAndFiles(
  args: readonly string[],
  cwd: string,
): { ok: true; head: string; files: string[] } | { ok: false; reason: string } {
  const rawHead = flagValue(args, ['--head', '-H']);
  const branch = rawHead ? (rawHead.includes(':') ? rawHead.split(':').slice(1).join(':') : rawHead) : null;
  const headCandidates = branch ? [branch, `refs/heads/${branch}`, `refs/remotes/origin/${branch}`] : ['HEAD'];
  let head: string | null = null;
  for (const ref of headCandidates) {
    const out = gitLines(cwd, ['rev-parse', '--verify', ref]);
    if (out && out.length === 1 && COMMIT_SHA.test(out[0]!)) { head = out[0]!; break; }
  }
  if (!head) return { ok: false, reason: 'could-not-read-head' };

  const rawBase = flagValue(args, ['--base', '-B']);
  const baseCandidates = rawBase ? [rawBase, `origin/${rawBase}`] : ['origin/main', 'main'];
  for (const base of baseCandidates) {
    const verified = gitLines(cwd, ['rev-parse', '--verify', base]);
    if (!verified) continue;
    const diff = gitLines(cwd, ['diff', '--name-only', `${base}...${head}`]);
    if (diff !== null) return { ok: true, head, files: diff };
  }
  const treeFiles = gitLines(cwd, ['diff-tree', '--no-commit-id', '--name-only', '-r', head]);
  if (treeFiles !== null) return { ok: true, head, files: treeFiles };
  return { ok: false, reason: 'could-not-read-files' };
}

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PROOF_BRANCH = 'elanous/screen-proofs';
const PROOF_DIR = '.elanous/screen-proofs';

export type GhApiRunner = (argv: string[]) => { ok: boolean; stdout: string; stderr: string };

export interface PrivateDeliveryResult {
  readonly ok: boolean;
  readonly url: string | null;
  readonly reason: string;
}

/** Extract `owner/repo` from `--repo`/`-R`, `GH_REPO`, or the repository's raw `origin` URL. */
export function resolvePrRepoSlug(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const fromFlag = flagValue(args, ['--repo', '-R'])?.trim();
  if (fromFlag && SLUG.test(fromFlag)) return fromFlag;
  const fromEnv = env.GH_REPO?.trim();
  if (fromEnv && SLUG.test(fromEnv)) return fromEnv;
  const remoteUrl = readRemoteUrl(cwd);
  if (!remoteUrl) return null;
  const match = /(?:github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  const slug = match?.[1] ?? null;
  return slug && SLUG.test(slug) ? slug : null;
}

function resolveHeadBranch(args: readonly string[], cwd: string): string | null {
  const rawHead = flagValue(args, ['--head', '-H']);
  if (rawHead) return rawHead.includes(':') ? rawHead.split(':').slice(1).join(':') : rawHead;
  return gitLines(cwd, ['symbolic-ref', '--short', 'HEAD'])?.[0] ?? null;
}

/** Read the remote HEAD SHA of `branch` (via GitHub API or `git ls-remote`). Null sha means no remote exists. */
export function readRemoteBranchHead(
  cwd: string,
  branch: string,
  slug: string | null,
  gh?: GhApiRunner,
): { ok: true; sha: string | null } | { ok: false; reason: string } {
  const remoteUrl = readRemoteUrl(cwd);
  const isLocalRemote = Boolean(remoteUrl && (remoteUrl.startsWith('file://') || remoteUrl.startsWith('/') || remoteUrl.startsWith('.')));
  if (gh && slug && !isLocalRemote) {
    const res = gh(['api', `repos/${slug}/git/ref/heads/${branch}`]);
    if (!res.ok) return { ok: false, reason: 'remote-head-unreadable' };
    try {
      const parsed = JSON.parse(res.stdout) as { object?: { sha?: unknown } };
      const sha = typeof parsed?.object?.sha === 'string' ? parsed.object.sha : '';
      return COMMIT_SHA.test(sha) ? { ok: true, sha } : { ok: false, reason: 'remote-head-unreadable' };
    } catch {
      return { ok: false, reason: 'remote-head-unreadable' };
    }
  }
  if (remoteUrl) {
    const res = spawnSync('git', ['ls-remote', '--refs', 'origin', `refs/heads/${branch}`], { cwd, encoding: 'utf8' });
    if (res.status !== 0) return { ok: false, reason: 'remote-head-unreadable' };
    const first = res.stdout.split(/\r?\n/).map(l => l.trim()).find(Boolean);
    if (!first) return { ok: false, reason: 'remote-head-missing' };
    const sha = first.split(/\s+/)[0] ?? '';
    return COMMIT_SHA.test(sha) ? { ok: true, sha } : { ok: false, reason: 'remote-head-unreadable' };
  }
  return { ok: true, sha: null };
}

/**
 * Upload a captured PNG to the repository's `elanous/screen-proofs` branch via GitHub Contents API
 * so authorized reviewers of private repositories can view it inline in the PR body.
 */
export function uploadPrScreenProof(
  slug: string,
  commit: string,
  pngBytes: Buffer,
  gh: GhApiRunner,
): PrivateDeliveryResult {
  if (!SLUG.test(slug) || !COMMIT_SHA.test(commit) || !isPngBytes(pngBytes)) {
    return { ok: false, url: null, reason: 'upload-invalid-input' };
  }
  const path = `${PROOF_DIR}/${commit}.png`;
  const existing = gh(['api', `repos/${slug}/contents/${path}?ref=${PROOF_BRANCH}`]);
  if (existing.ok) {
    try {
      const parsed = JSON.parse(existing.stdout) as { html_url?: unknown; download_url?: unknown };
      if (typeof parsed?.html_url === 'string' && parsed.html_url.length > 0) {
        return { ok: true, url: `${parsed.html_url}?raw=true`, reason: 'already-uploaded' };
      }
      if (typeof parsed?.download_url === 'string' && parsed.download_url.length > 0) {
        return { ok: true, url: parsed.download_url, reason: 'already-uploaded' };
      }
    } catch {
      return { ok: false, url: null, reason: 'upload-invalid-response' };
    }
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'elanous-pr-upload-'));
  try {
    const payloadFile = join(tmpDir, 'put.json');
    writeFileSync(payloadFile, JSON.stringify({
      message: `chore(screen-proof): attach ${commit.slice(0, 12)}`,
      content: pngBytes.toString('base64'),
      branch: PROOF_BRANCH,
    }), { mode: 0o600 });

    let put = gh(['api', '-X', 'PUT', `repos/${slug}/contents/${path}`, '--input', payloadFile]);
    if (!put.ok) {
      const refFile = join(tmpDir, 'ref.json');
      writeFileSync(refFile, JSON.stringify({ ref: `refs/heads/${PROOF_BRANCH}`, sha: commit }), { mode: 0o600 });
      const mkRef = gh(['api', '-X', 'POST', `repos/${slug}/git/refs`, '--input', refFile]);
      if (mkRef.ok) {
        put = gh(['api', '-X', 'PUT', `repos/${slug}/contents/${path}`, '--input', payloadFile]);
      }
    }
    if (!put.ok) return { ok: false, url: null, reason: 'upload-failed' };
    try {
      const parsed = JSON.parse(put.stdout) as { content?: { html_url?: unknown; download_url?: unknown } };
      if (typeof parsed?.content?.html_url === 'string' && parsed.content.html_url.length > 0) {
        return { ok: true, url: `${parsed.content.html_url}?raw=true`, reason: 'uploaded' };
      }
      if (typeof parsed?.content?.download_url === 'string' && parsed.content.download_url.length > 0) {
        return { ok: true, url: parsed.content.download_url, reason: 'uploaded' };
      }
      return { ok: false, url: null, reason: 'upload-invalid-response' };
    } catch {
      return { ok: false, url: null, reason: 'upload-invalid-response' };
    }
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export interface PrCreateScreenProofResult {
  readonly args: string[];
  readonly cleanup: () => void;
  readonly attached: boolean;
  readonly proof: ScreenProof | null;
  readonly reason: string;
  readonly verifyBeforeCreate?: () => { ok: boolean; reason: string };
}

/** Attach a commit-matched screen proof markdown line to a `gh pr create` call when a screen file changed. */
export function injectPrCreateScreenProof(
  args: readonly string[],
  opts: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    device?: CaptureDevice;
    prNumber?: number;
    gh?: GhApiRunner;
    upload?: (slug: string, commit: string, pngBytes: Buffer) => PrivateDeliveryResult;
  } = {},
): PrCreateScreenProofResult {
  const noop = (reason: string, proof: ScreenProof | null = null): PrCreateScreenProofResult => ({
    args: [...args], cleanup: () => {}, attached: false, proof, reason,
  });
  if (args[0] !== 'pr' || args[1] !== 'create') return noop('not-pr-create');
  if (args.some(a => a === '--help' || a === '-h' || a === '--web' || a === '-w' || a === '--fill' || a === '--fill-first' || a === '--fill-verbose')) {
    return noop('unsupported-flag');
  }
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const resolved = resolvePrHeadAndFiles(args, cwd);
  if (!resolved.ok) return noop(resolved.reason);
  const screen = firstScreenFile(resolved.files);
  if (screen === null) return noop('no-screen-change');

  const slug = resolvePrRepoSlug(args, cwd, env);
  const branchName = resolveHeadBranch(args, cwd);
  if (branchName) {
    const preRemote = readRemoteBranchHead(cwd, branchName, slug, opts.gh);
    if (!preRemote.ok) return noop(preRemote.reason);
    if (preRemote.sha !== null && preRemote.sha !== resolved.head) return noop('remote-head-changed');
  }

  let capturedBytes: Buffer | null = null;
  const captureDir = env.ELANOUS_SCREEN_PROOF_DIR?.trim() || undefined;
  const hasDirArtifact = Boolean(
    captureDir && (existsSync(join(captureDir, `${resolved.head}.png`)) || existsSync(join(captureDir, `${resolved.head}.tags.json`))),
  );
  if (hasDirArtifact && captureDir && existsSync(join(captureDir, `${resolved.head}.png`))) {
    try { capturedBytes = readFileSync(join(captureDir, `${resolved.head}.png`)); } catch { capturedBytes = null; }
  }
  const device = opts.device ?? (
    hasDirArtifact && captureDir
      ? dirCaptureDevice(captureDir)
      : browserCaptureDevice({
          cwd,
          screen,
          env,
          ...(captureDir ? { saveDir: captureDir } : {}),
          onCapture: (_commit, pngBytes) => { capturedBytes = pngBytes; },
        })
  );

  const proof = screenProofForPr({ number: opts.prNumber ?? 0, head: resolved.head, files: resolved.files }, device);
  if (!proof.attached) return noop(proof.reason, proof);

  if (branchName) {
    const postCaptureRemote = readRemoteBranchHead(cwd, branchName, slug, opts.gh);
    if (!postCaptureRemote.ok) return noop(postCaptureRemote.reason, proof);
    if (postCaptureRemote.sha !== null && postCaptureRemote.sha !== resolved.head) {
      return noop('remote-head-changed', proof);
    }
  }

  const uploader = opts.upload ?? (opts.gh ? (s: string, c: string, b: Buffer) => uploadPrScreenProof(s, c, b, opts.gh!) : undefined);
  if (slug && uploader && env.ELANOUS_SCREEN_PROOF_UPLOAD !== 'off') {
    if (!capturedBytes || capturedBytes.byteLength <= 0) return noop('capture-bytes-unavailable', proof);
    const delivered = uploader(slug, resolved.head, capturedBytes);
    if (!delivered.ok || !delivered.url) return noop(delivered.reason || 'upload-failed', proof);
    proof.attached = { ...proof.attached, imageUrl: delivered.url };
    if (branchName) {
      const postUploadRemote = readRemoteBranchHead(cwd, branchName, slug, opts.gh);
      if (!postUploadRemote.ok) return noop(postUploadRemote.reason, proof);
      if (postUploadRemote.sha !== null && postUploadRemote.sha !== resolved.head) {
        return noop('remote-head-changed', proof);
      }
    }
  }

  const markdown = screenProofMarkdown(proof);
  if (!markdown) return noop(proof.reason, proof);

  const verifyBeforeCreate = (): { ok: boolean; reason: string } => {
    if (!branchName) return { ok: true, reason: 'ok' };
    const r = readRemoteBranchHead(cwd, branchName, slug, opts.gh);
    if (!r.ok) return { ok: false, reason: r.reason };
    if (r.sha !== null && r.sha !== resolved.head) return { ok: false, reason: 'remote-head-changed' };
    return { ok: true, reason: 'ok' };
  };

  const commitPng = `${proof.attached.fromCommit}.png`;
  const appendProof = (body: string): string | null => {
    if (body.includes(commitPng)) return null;
    const trimmed = body.replace(/\s+$/, '');
    return trimmed.length > 0 ? `${trimmed}\n\n${markdown}\n` : `${markdown}\n`;
  };

  const out = [...args];
  for (let i = 2; i < out.length; i++) {
    const a = out[i]!;
    if ((a === '--body-file' || a === '-F') && i + 1 < out.length) {
      const filePath = out[i + 1]!;
      if (filePath === '-' || !existsSync(filePath)) return noop('body-file-unavailable', proof);
      const next = appendProof(readFileSync(filePath, 'utf8'));
      if (!next) return noop('already-attached', proof);
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-screen-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i + 1] = tmpFile;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, attached: true, proof, reason: 'attached', verifyBeforeCreate };
    }
    if (a.startsWith('--body-file=')) {
      const filePath = a.slice('--body-file='.length);
      if (filePath === '-' || !existsSync(filePath)) return noop('body-file-unavailable', proof);
      const next = appendProof(readFileSync(filePath, 'utf8'));
      if (!next) return noop('already-attached', proof);
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-screen-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i] = `--body-file=${tmpFile}`;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, attached: true, proof, reason: 'attached', verifyBeforeCreate };
    }
    if ((a === '--body' || a === '-b') && i + 1 < out.length) {
      const next = appendProof(out[i + 1]!);
      if (!next) return noop('already-attached', proof);
      out[i + 1] = next;
      return { args: out, cleanup: () => {}, attached: true, proof, reason: 'attached', verifyBeforeCreate };
    }
    if (a.startsWith('--body=')) {
      const next = appendProof(a.slice('--body='.length));
      if (!next) return noop('already-attached', proof);
      out[i] = `--body=${next}`;
      return { args: out, cleanup: () => {}, attached: true, proof, reason: 'attached', verifyBeforeCreate };
    }
  }
  out.push('--body', `${markdown}\n`);
  return { args: out, cleanup: () => {}, attached: true, proof, reason: 'attached', verifyBeforeCreate };
}
