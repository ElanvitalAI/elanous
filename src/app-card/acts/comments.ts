import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type PreviewCommentAuthor = 'owner' | 'invited';

export interface PreviewComment {
  readonly id: string;
  readonly app: string;
  readonly version: string;
  readonly x: number;
  readonly y: number;
  readonly elementName: string;
  readonly text: string;
  readonly author: PreviewCommentAuthor;
  readonly createdAt: string;
}

export interface PreviewCommentView extends PreviewComment {
  readonly earlierVersion: boolean;
}

export interface PinPreviewCommentInput {
  readonly app: string;
  readonly version: string | number;
  readonly x: number;
  readonly y: number;
  readonly elementName: string;
  readonly text: string;
  readonly author: PreviewCommentAuthor;
}

export interface PreparedCommentChange {
  readonly app: string;
  readonly commentId: string;
  readonly version: string;
  readonly place: string;
  readonly sentence: string;
  readonly earlierVersion: boolean;
}

export class PreviewCommentsError extends Error {
  constructor(readonly code: 'invalid-input' | 'page-image-not-allowed' | 'comments-unreadable' | 'comments-busy', message: string) {
    super(message);
    this.name = 'PreviewCommentsError';
  }
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const CONTROL_RE = /[\r\n\x00-\x1f\x7f]/u;
const FORBIDDEN_IMAGE_KEYS = ['image', 'screenshot', 'pageImage', 'dataUrl', 'thumbnail'] as const;

const json = (body: unknown, status: number): Response => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function assertCommentAppSlug(app: string): string {
  const trimmed = typeof app === 'string' ? app.trim() : '';
  if (!SLUG_RE.test(trimmed) || trimmed.includes('--')) {
    throw new PreviewCommentsError('invalid-input', 'invalid app slug');
  }
  return trimmed;
}

export function normalizeCommentVersion(version: string | number): string {
  const raw = typeof version === 'number'
    ? (Number.isInteger(version) && version > 0 ? String(version) : '')
    : (typeof version === 'string' ? version.trim() : '');
  if (!raw || raw.length > 64 || CONTROL_RE.test(raw)) {
    throw new PreviewCommentsError('invalid-input', 'invalid version');
  }
  return raw;
}

function versionKey(version: string): string {
  return version.trim().replace(/^v(?=\d)/iu, '');
}

export function isEarlierCommentVersion(commentVersion: string, currentVersion?: string | null): boolean {
  if (currentVersion === undefined || currentVersion === null || !String(currentVersion).trim()) return false;
  return versionKey(commentVersion) !== versionKey(String(currentVersion));
}

function commentsFile(root: string, slug: string): string {
  return join(root, 'app-preview-comments', `${slug}.json`);
}

function parseStoredComment(raw: unknown, expectedApp: string): PreviewComment {
  if (!isRecord(raw)) throw new PreviewCommentsError('comments-unreadable', 'corrupt comment entry');
  if (typeof raw.id !== 'string' || !raw.id) throw new PreviewCommentsError('comments-unreadable', 'corrupt comment id');
  if (raw.app !== expectedApp) throw new PreviewCommentsError('comments-unreadable', 'comment belongs to another app');
  if (typeof raw.version !== 'string' || !raw.version.trim()) throw new PreviewCommentsError('comments-unreadable', 'corrupt comment version');
  if (typeof raw.x !== 'number' || !Number.isFinite(raw.x) || raw.x < 0 || raw.x > 1) {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt comment x');
  }
  if (typeof raw.y !== 'number' || !Number.isFinite(raw.y) || raw.y < 0 || raw.y > 1) {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt comment y');
  }
  if (typeof raw.elementName !== 'string' || !raw.elementName.trim()) {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt elementName');
  }
  if (typeof raw.text !== 'string' || !raw.text.trim()) {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt comment text');
  }
  if (raw.author !== 'owner' && raw.author !== 'invited') {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt comment author');
  }
  if (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) {
    throw new PreviewCommentsError('comments-unreadable', 'corrupt createdAt');
  }
  return {
    id: raw.id,
    app: raw.app,
    version: raw.version,
    x: raw.x,
    y: raw.y,
    elementName: raw.elementName,
    text: raw.text,
    author: raw.author,
    createdAt: raw.createdAt,
  };
}

function readStoredComments(file: string, slug: string): PreviewComment[] {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new PreviewCommentsError('comments-unreadable', 'could not read comments store');
  }
  if (!st.isFile()) throw new PreviewCommentsError('comments-unreadable', 'comments store is not a file');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new PreviewCommentsError('comments-unreadable', 'could not parse comments store');
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.comments)) {
    throw new PreviewCommentsError('comments-unreadable', 'invalid comments store shape');
  }
  return parsed.comments.map(entry => parseStoredComment(entry, slug));
}

function acquireLock(lockPath: string, staleAfterMs = 30_000): number {
  const deadline = Date.now() + 250;
  while (true) {
    try {
      return openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw new PreviewCommentsError('comments-unreadable', 'could not lock comments store');
      try {
        const st = lstatSync(lockPath);
        if (Date.now() - st.mtimeMs > staleAfterMs) unlinkSync(lockPath);
      } catch {
        // another process released or replaced the lock
      }
      if (Date.now() >= deadline) {
        throw new PreviewCommentsError('comments-busy', 'comments store is busy');
      }
      // Yield briefly while another process owns the comments lock before retrying.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

export function pinPreviewComment(
  root: string,
  input: PinPreviewCommentInput,
  now: () => Date = () => new Date(),
): PreviewComment {
  const slug = assertCommentAppSlug(input.app);
  const version = normalizeCommentVersion(input.version);
  if (typeof input.x !== 'number' || !Number.isFinite(input.x) || input.x < 0 || input.x > 1) {
    throw new PreviewCommentsError('invalid-input', 'x must be between 0 and 1');
  }
  if (typeof input.y !== 'number' || !Number.isFinite(input.y) || input.y < 0 || input.y > 1) {
    throw new PreviewCommentsError('invalid-input', 'y must be between 0 and 1');
  }
  const elementName = typeof input.elementName === 'string' ? input.elementName.trim() : '';
  if (!elementName || elementName.length > 120 || CONTROL_RE.test(elementName)) {
    throw new PreviewCommentsError('invalid-input', 'elementName is required');
  }
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text || text.length > 1000) {
    throw new PreviewCommentsError('invalid-input', 'comment text is required');
  }
  if (input.author !== 'owner' && input.author !== 'invited') {
    throw new PreviewCommentsError('invalid-input', 'invalid author');
  }

  const file = commentsFile(root, slug);
  mkdirSync(join(root, 'app-preview-comments'), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  const fd = acquireLock(lock);
  try {
    const existing = readStoredComments(file, slug);
    const comment: PreviewComment = {
      id: `cmt_${randomUUID().slice(0, 12)}`,
      app: slug,
      version,
      x: Math.round(input.x * 10_000) / 10_000,
      y: Math.round(input.y * 10_000) / 10_000,
      elementName,
      text,
      author: input.author,
      createdAt: now().toISOString(),
    };
    const next = [...existing, comment];
    const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify({ comments: next }, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
    return comment;
  } finally {
    closeSync(fd);
    try { unlinkSync(lock); } catch { /* ignore */ }
  }
}

export function listPreviewComments(
  root: string,
  app: string,
  currentVersion?: string | null,
): PreviewCommentView[] {
  const slug = assertCommentAppSlug(app);
  const comments = readStoredComments(commentsFile(root, slug), slug);
  return comments
    .map(comment => ({
      ...comment,
      earlierVersion: isEarlierCommentVersion(comment.version, currentVersion),
    }))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function formatCommentPlace(comment: Pick<PreviewComment, 'elementName' | 'x' | 'y'>): string {
  return `${comment.elementName} (${Math.round(comment.x * 100)}%, ${Math.round(comment.y * 100)}%)`;
}

export function prepareCommentChangeRequest(
  comment: Pick<PreviewComment, 'id' | 'app' | 'version' | 'x' | 'y' | 'elementName' | 'text'>,
  options?: { readonly appTitle?: string; readonly currentVersion?: string | null },
): PreparedCommentChange {
  const place = formatCommentPlace(comment);
  const appLabel = options?.appTitle?.trim() || comment.app;
  const earlierVersion = isEarlierCommentVersion(comment.version, options?.currentVersion);
  return {
    app: comment.app,
    commentId: comment.id,
    version: comment.version,
    place,
    earlierVersion,
    sentence: `Update ${appLabel} (version ${comment.version}, ${place}): ${comment.text.trim()}`,
  };
}

export async function handleAppComments(
  req: Request,
  opts: {
    readonly root: string;
    readonly appSlug: string;
    readonly currentVersion?: string | null;
    readonly author: PreviewCommentAuthor;
    readonly now?: () => Date;
  },
): Promise<Response> {
  if (req.method === 'GET') {
    try {
      const comments = listPreviewComments(opts.root, opts.appSlug, opts.currentVersion);
      return json({ comments, currentVersion: opts.currentVersion ?? null }, 200);
    } catch (error) {
      if (error instanceof PreviewCommentsError && error.code === 'invalid-input') {
        return json({ error: error.code }, 400);
      }
      return json({ error: 'comments-unreadable' }, 503);
    }
  }
  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405);
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid-json' }, 400);
  }
  if (!isRecord(body)) return json({ error: 'invalid-input' }, 400);
  for (const key of FORBIDDEN_IMAGE_KEYS) {
    if (body[key] !== undefined && body[key] !== null) {
      return json({ error: 'page-image-not-allowed' }, 400);
    }
  }
  try {
    const comment = pinPreviewComment(opts.root, {
      app: opts.appSlug,
      version: (body.version as string | number) ?? opts.currentVersion ?? '',
      x: body.x as number,
      y: body.y as number,
      elementName: body.elementName as string,
      text: body.text as string,
      author: opts.author,
    }, opts.now);
    return json({ comment }, 201);
  } catch (error) {
    if (error instanceof PreviewCommentsError) {
      const status = error.code === 'invalid-input' || error.code === 'page-image-not-allowed' ? 400 : 503;
      return json({ error: error.code }, status);
    }
    return json({ error: 'comments-unreadable' }, 503);
  }
}
