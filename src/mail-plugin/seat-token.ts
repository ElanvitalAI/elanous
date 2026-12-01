// ELANOUS-MAIL-PLUGIN — HMAC-SHA256 signed seat identity token (installed via seat env).
// MCP tools and CLI hooks verify this token fail-closed so callers can never spoof `from` or read another seat's inbox.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAIL_SEAT_TOKEN_ENV = 'ELANOUS_MAIL_SEAT_TOKEN';
export const MAIL_SEAT_SECRET_ENV = 'ELANOUS_MAIL_SEAT_SECRET';

const SEAT_ID_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const TOKEN_VERSION = 'v1';

export interface VerifiedSeatIdentity {
  readonly seat: string;
  readonly issuedAt: number;
}

export type SeatTokenVerification =
  | { readonly ok: true; readonly identity: VerifiedSeatIdentity }
  | { readonly ok: false; readonly reason: 'missing-token' | 'missing-secret' | 'malformed' | 'invalid-seat' | 'bad-signature' | 'seat-mismatch' };

function signPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function normalizeSeatId(seat: string): string {
  return seat.trim().toUpperCase();
}

export function mintSeatToken(input: {
  readonly seat: string;
  readonly secret: string;
  readonly issuedAt?: number;
}): string {
  const seat = normalizeSeatId(input.seat);
  if (!SEAT_ID_PATTERN.test(seat)) throw new Error(`invalid seat identifier: ${input.seat}`);
  if (!input.secret) throw new Error('seat token secret is required');
  const issuedAt = Math.floor(input.issuedAt ?? Date.now());
  if (!Number.isFinite(issuedAt) || issuedAt < 0) throw new Error('invalid issuedAt timestamp');
  const payload = `${TOKEN_VERSION}.${seat}.${issuedAt}`;
  const sig = signPayload(payload, input.secret);
  return `${payload}.${sig}`;
}

export function verifySeatToken(input: {
  readonly token: string | undefined;
  readonly secret: string | undefined;
  readonly expectedSeat?: string;
}): SeatTokenVerification {
  if (!input.secret) return { ok: false, reason: 'missing-secret' };
  const raw = input.token?.trim();
  if (!raw) return { ok: false, reason: 'missing-token' };
  const parts = raw.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return { ok: false, reason: 'malformed' };
  const [, seatRaw, issuedAtRaw, sig] = parts;
  if (!seatRaw || !SEAT_ID_PATTERN.test(seatRaw)) return { ok: false, reason: 'invalid-seat' };
  if (!issuedAtRaw || !/^\d+$/.test(issuedAtRaw)) return { ok: false, reason: 'malformed' };
  const issuedAt = Number(issuedAtRaw);
  if (!Number.isSafeInteger(issuedAt)) return { ok: false, reason: 'malformed' };
  const payload = `${TOKEN_VERSION}.${seatRaw}.${issuedAtRaw}`;
  const expectedSig = signPayload(payload, input.secret);
  const actualBuf = Buffer.from(sig ?? '', 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, reason: 'bad-signature' };
  }
  if (input.expectedSeat !== undefined && normalizeSeatId(input.expectedSeat) !== seatRaw) {
    return { ok: false, reason: 'seat-mismatch' };
  }
  return { ok: true, identity: { seat: seatRaw, issuedAt } };
}

export function resolveVerifiedSeatFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  secretOverride?: string,
  expectedSeat?: string,
): SeatTokenVerification {
  return verifySeatToken({
    token: env[MAIL_SEAT_TOKEN_ENV],
    secret: secretOverride ?? env[MAIL_SEAT_SECRET_ENV],
    expectedSeat,
  });
}
