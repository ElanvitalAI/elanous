import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../../instance/cli-bin.js';

export type AppProtectionEnvironment = 'preview' | 'live';
export interface AppProtectionStatus {
  readonly enabled: boolean;
  readonly environment: AppProtectionEnvironment;
  readonly lockoutMs: number;
  readonly lockedVisitors: number;
}
export interface AppProtectionOptions {
  readonly directory: string;
  readonly now?: () => number;
  readonly lockoutMs?: number;
}

type VisitorRecord = { failures: number; lockedUntil: number };
type Entry = {
  salt: string;
  password: string;
  signer: string;
  lockoutMs: number;
  visitors: Record<string, VisitorRecord>;
};
type Vault = Record<string, Entry>;

const COOKIE = 'elanous_app_protection';
const VISITOR_COOKIE = 'elanous_app_visitor';
type ProtectionPolicy = { lockout_ms: number; max_password_bytes: number };
function protectionPolicy(): ProtectionPolicy {
  const value: unknown = parse(readFileSync(join(runtimeRoot(), 'graphs/policies/app-protection.yaml'), 'utf8'));
  if (!value || typeof value !== 'object') throw new Error('invalid app protection policy');
  const policy = value as Partial<ProtectionPolicy>;
  if (!Number.isSafeInteger(policy.lockout_ms) || policy.lockout_ms! <= 0
    || !Number.isSafeInteger(policy.max_password_bytes) || policy.max_password_bytes! <= 0) {
    throw new Error('invalid app protection policy');
  }
  return policy as ProtectionPolicy;
}

function key(slug: string, environment: AppProtectionEnvironment): string {
  return `${slug}:${environment}`;
}
function b64(value: Buffer): string { return value.toString('base64url'); }
function unb64(value: string): Buffer { return Buffer.from(value, 'base64url'); }
function safeEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}
function hashPassword(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 16_384, r: 8, p: 1 });
}
function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const [candidate, ...rest] = part.trim().split('=');
    if (candidate === name && rest.length) return rest.join('=');
  }
  return undefined;
}
function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; Max-Age=${Math.max(0, Math.floor(maxAge / 1000))}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}
function html(lockoutMs?: number): string {
  const message = lockoutMs === undefined
    ? 'This app is protected. Enter the password to continue.'
    : `Too many incorrect attempts. Try again in ${Math.ceil(lockoutMs / 1000)} seconds.`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Password required</title></head><body><main><h1>Password required</h1><p>${message}</p>${lockoutMs === undefined ? '<form method="post" action="/__protection"><label>Password <input name="password" type="password" autocomplete="current-password" required></label><button type="submit">Continue</button></form>' : ''}</main></body></html>`;
}

export class AppProtectionVault {
  private readonly path: string;
  private readonly now: () => number;
  private readonly defaultLockoutMs: number;
  private readonly maxPasswordBytes: number;
  private vault: Vault;

  constructor(options: AppProtectionOptions) {
    this.path = join(options.directory, 'app-protection-vault.json');
    this.now = options.now ?? Date.now;
    const policy = protectionPolicy();
    this.defaultLockoutMs = options.lockoutMs ?? policy.lockout_ms;
    this.maxPasswordBytes = policy.max_password_bytes;
    this.vault = this.read();
  }

  set(slug: string, environment: AppProtectionEnvironment, password: string): void {
    if (!password || Buffer.byteLength(password, 'utf8') > this.maxPasswordBytes) throw new Error('password is invalid');
    const salt = randomBytes(16);
    this.vault[key(slug, environment)] = {
      salt: b64(salt), password: b64(hashPassword(password, salt)), signer: b64(randomBytes(32)),
      lockoutMs: this.defaultLockoutMs, visitors: {},
    };
    this.persist();
  }

  clear(slug: string, environment: AppProtectionEnvironment): void {
    delete this.vault[key(slug, environment)];
    this.persist();
  }

  status(slug: string, environment: AppProtectionEnvironment): AppProtectionStatus {
    const entry = this.vault[key(slug, environment)];
    const now = this.now();
    const lockedVisitors = entry ? Object.values(entry.visitors).filter(visitor => visitor.lockedUntil > now).length : 0;
    return { enabled: Boolean(entry), environment, lockoutMs: entry?.lockoutMs ?? this.defaultLockoutMs, lockedVisitors };
  }

  guard(req: Request, slug: string, environment: AppProtectionEnvironment): Response | Promise<Response> | undefined {
    const entry = this.vault[key(slug, environment)];
    if (!entry) return undefined;
    const url = new URL(req.url);
    const visitor = cookieValue(req.headers.get('cookie'), VISITOR_COOKIE) ?? randomBytes(18).toString('hex');
    const visitorHeader = cookie(VISITOR_COOKIE, visitor, entry.lockoutMs, url.protocol === 'https:');
    const access = cookieValue(req.headers.get('cookie'), COOKIE);
    if (this.validAccess(access, slug, environment, entry)) return undefined;
    const visitorRecord = entry.visitors[visitor];
    const now = this.now();
    if (visitorRecord?.lockedUntil && visitorRecord.lockedUntil > now) {
      return new Response(html(visitorRecord.lockedUntil - now), { status: 429, headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'set-cookie': visitorHeader } });
    }
    if (url.pathname === '/__protection' && req.method === 'POST') {
      return this.submit(req, slug, environment, entry, visitor, visitorHeader);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Password required', { status: 401, headers: { 'cache-control': 'no-store', 'set-cookie': visitorHeader } });
    }
    return new Response(req.method === 'HEAD' ? null : html(), { status: 401, headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'set-cookie': visitorHeader } });
  }

  private async submit(req: Request, slug: string, environment: AppProtectionEnvironment, entry: Entry, visitor: string, visitorHeader: string): Promise<Response> {
    const form = await req.formData().catch(() => null);
    // The form body is asynchronous: protection may have been cleared or another
    // request may have locked this visitor while it was being read.
    if (this.vault[key(slug, environment)] !== entry) {
      return new Response('Protection changed. Retry.', { status: 409, headers: { 'cache-control': 'no-store' } });
    }
    const lockedUntil = entry.visitors[visitor]?.lockedUntil ?? 0;
    if (lockedUntil > this.now()) {
      return new Response(html(lockedUntil - this.now()), { status: 429, headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'set-cookie': visitorHeader } });
    }
    const password = form?.get('password');
    const supplied = typeof password === 'string' ? password : '';
    if (Buffer.byteLength(supplied, 'utf8') > this.maxPasswordBytes) {
      return new Response('Password required', { status: 401, headers: { 'cache-control': 'no-store', 'set-cookie': visitorHeader } });
    }
    const expected = unb64(entry.password);
    const actual = hashPassword(supplied, unb64(entry.salt));
    const record = entry.visitors[visitor] ?? { failures: 0, lockedUntil: 0 };
    if (safeEqual(actual, expected)) {
      delete entry.visitors[visitor];
      this.persist();
      const exp = this.now() + 60 * 60 * 1000;
      const token = `${slug}.${environment}.${exp}.${randomBytes(18).toString('hex')}`;
      const signature = b64(createHmac('sha256', unb64(entry.signer)).update(token).digest());
      const headers = new Headers({ location: '/', 'cache-control': 'no-store' });
      headers.append('set-cookie', visitorHeader);
      headers.append('set-cookie', cookie(COOKIE, `${token}.${signature}`, exp - this.now(), new URL(req.url).protocol === 'https:'));
      return new Response(null, { status: 303, headers });
    }
    record.failures += 1;
    if (record.failures >= 10) {
      record.lockedUntil = this.now() + entry.lockoutMs;
      record.failures = 0;
    }
    entry.visitors[visitor] = record;
    this.persist();
    const remaining = record.lockedUntil > this.now() ? record.lockedUntil - this.now() : undefined;
    return new Response(html(remaining), { status: remaining === undefined ? 401 : 429, headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'set-cookie': visitorHeader } });
  }

  private validAccess(value: string | undefined, slug: string, environment: AppProtectionEnvironment, entry: Entry): boolean {
    if (!value) return false;
    const parts = value.split('.');
    if (parts.length !== 5 || parts[0] !== slug || parts[1] !== environment) return false;
    const expiry = Number(parts[2]);
    if (!Number.isSafeInteger(expiry) || expiry <= this.now()) return false;
    const token = parts.slice(0, 4).join('.');
    const signature = unb64(parts[4]!);
    return safeEqual(createHmac('sha256', unb64(entry.signer)).update(token).digest(), signature);
  }

  private read(): Vault {
    let contents: string;
    try {
      contents = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    const parsed: unknown = JSON.parse(contents);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid app protection vault');
    }
    return parsed as Vault;
  }
  private persist(): void {
    mkdirSync(join(this.path, '..'), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.vault), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, this.path);
  }
}

export const APP_PROTECTION_COOKIE_NAME = COOKIE;
export function appProtectionEnvironment(hostname: string): AppProtectionEnvironment {
  return hostname.endsWith('.app.localhost') || hostname.includes('-sim--') || hostname.includes('-preview.') ? 'preview' : 'live';
}
export function appProtectionSecretDigest(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}
