// ── member-file-share-routes — 회원 파일 공유 링크 HTTP 배선 (MEMBER-FILE-SHARE-LINK-WIRE) ──
//
// #39544 원장(`member-share-link.ts`) + #39565 파일 원장(`member-share-ledger-file.ts`) +
// ObjectStore generation 결속(`object-store.ts`) 을 회원 API 와 공개 읽기 경로에 배선한다.
//   - POST /v1/members/files/share-links          (소유 회원 인증 · generation 결속 발급)
//   - POST /v1/members/files/share-links/reissue  (소유 회원 인증 · 옛 토큰 무효화 + 신규 발급)
//   - POST /v1/members/files/share-links/revoke   (소유 회원 인증 · 개별 폐기)
//   - GET  /v1/share-links/<mfs1_...>             (토큰 기반 읽기 전용 · generation 불일치 시 410)

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ObjectStore } from '../../storage/object-store.js';
import {
  assertMemberObjectKey,
  createMemberShareLink,
  reissueMemberShareLink,
  resolveMemberShareLink,
  revokeMemberShareLink,
  type MemberShareLedger,
} from '../../storage/member-share-link.js';

export interface MemberFileShareRouteOptions {
  readonly ledger: MemberShareLedger;
  readonly store: Pick<ObjectStore, 'head' | 'get'>;
  /** Must resolve identity from the server-verified member session; body memberId is never trusted. */
  readonly resolveOwner: (request: Request) => Promise<{ memberId: string } | null>;
  readonly now?: () => number;
}

const SHARE_TOKEN_PATH_RE = /^\/v1\/share-links\/(mfs1_[A-Za-z0-9_-]{20,128})$/;

function jsonNoStore(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function safeAttachmentName(objectKey: string): string {
  const base = basename(objectKey).replace(/[^A-Za-z0-9._-]/g, '_');
  return base || 'shared-file';
}

function mapShareError(error: unknown): Response {
  const msg = error instanceof Error ? error.message : '';
  if (msg.includes('not owned by caller')) return jsonNoStore({ error: 'forbidden' }, 403);
  if (msg.includes('already revoked') || msg.includes('superseded') || msg.includes('revoked') || msg.includes('expired')) {
    return jsonNoStore({ error: 'share-link-unavailable' }, 410);
  }
  if (msg.includes('unknown member share token')) return jsonNoStore({ error: 'share-link-not-found' }, 404);
  if (msg.includes('invalid member object key') || msg.includes('invalid member share options')) {
    return jsonNoStore({ error: 'invalid-share-request' }, 400);
  }
  return jsonNoStore({ error: 'share-link-error' }, 500);
}

/** Handles authenticated member share-link management and public read-only token downloads. */
export async function handleMemberFileShareRequest(
  req: Request,
  options: MemberFileShareRouteOptions,
): Promise<Response> {
  const method = req.method.toUpperCase();
  const pathname = new URL(req.url).pathname;
  const now = options.now ?? (() => Date.now());

  // 1) Public read-only token download: GET /v1/share-links/<mfs1_...>
  const tokenMatch = SHARE_TOKEN_PATH_RE.exec(pathname);
  if (tokenMatch) {
    if (method !== 'GET') return jsonNoStore({ error: 'method-not-allowed' }, 405);
    const token = tokenMatch[1]!;
    let resolved;
    try {
      resolved = resolveMemberShareLink(options.ledger, token, { now: now() });
    } catch (error) {
      return mapShareError(error);
    }
    const dir = mkdtempSync(join(tmpdir(), 'member-share-read-'));
    try {
      const targetFile = join(dir, 'payload');
      try {
        options.store.get(resolved.objectKey, targetFile, { generation: resolved.generation });
      } catch {
        // Object missing or replaced with a newer generation → fail closed (never serve overwritten bytes).
        return jsonNoStore({ error: 'share-object-version-unavailable' }, 410);
      }
      const bytes = readFileSync(targetFile);
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${safeAttachmentName(resolved.objectKey)}"`,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 2) Authenticated member management endpoints
  if (
    pathname !== '/v1/members/files/share-links'
    && pathname !== '/v1/members/files/share-links/reissue'
    && pathname !== '/v1/members/files/share-links/revoke'
  ) {
    return jsonNoStore({ error: 'not-found' }, 404);
  }
  if (method !== 'POST') return jsonNoStore({ error: 'method-not-allowed' }, 405);

  const owner = await options.resolveOwner(req);
  if (!owner?.memberId) return jsonNoStore({ error: 'unauthorized' }, 401);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonNoStore({ error: 'invalid-json' }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonNoStore({ error: 'invalid-json' }, 400);
  }

  if (pathname === '/v1/members/files/share-links') {
    if (typeof body.objectKey !== 'string') return jsonNoStore({ error: 'invalid-object-key' }, 400);
    let normalizedKey: string;
    try {
      normalizedKey = assertMemberObjectKey(body.objectKey);
    } catch (error) {
      return mapShareError(error);
    }
    // Enforce strict owner prefix binding: a member may only share files under their own namespace.
    if (!normalizedKey.startsWith(`members/${owner.memberId}/`)) {
      return jsonNoStore({ error: 'forbidden' }, 403);
    }
    const head = options.store.head(normalizedKey);
    if (!head.exists) return jsonNoStore({ error: 'file-not-found' }, 404);
    if (!head.generation) return jsonNoStore({ error: 'generation-unavailable' }, 409);
    const ttlMs = body.ttlMs === undefined ? undefined : Number(body.ttlMs);
    try {
      const issued = createMemberShareLink(options.ledger, normalizedKey, {
        ownerMemberId: owner.memberId,
        generation: head.generation,
        now: now(),
        ...(ttlMs !== undefined ? { ttlMs } : {}),
      });
      return jsonNoStore(
        {
          token: issued.token,
          sharePath: `/v1/share-links/${issued.token}`,
          objectKey: issued.objectKey,
          generation: issued.generation,
          createdAtMs: issued.createdAtMs,
          expiresAtMs: issued.expiresAtMs,
        },
        201,
      );
    } catch (error) {
      return mapShareError(error);
    }
  }

  if (pathname === '/v1/members/files/share-links/reissue') {
    if (typeof body.token !== 'string') return jsonNoStore({ error: 'invalid-token' }, 400);
    const ttlMs = body.ttlMs === undefined ? undefined : Number(body.ttlMs);
    try {
      const reissued = reissueMemberShareLink(options.ledger, body.token, {
        ownerMemberId: owner.memberId,
        now: now(),
        ...(ttlMs !== undefined ? { ttlMs } : {}),
      });
      return jsonNoStore(
        {
          token: reissued.token,
          sharePath: `/v1/share-links/${reissued.token}`,
          objectKey: reissued.objectKey,
          generation: reissued.generation,
          createdAtMs: reissued.createdAtMs,
          expiresAtMs: reissued.expiresAtMs,
        },
        200,
      );
    } catch (error) {
      return mapShareError(error);
    }
  }

  // POST /v1/members/files/share-links/revoke
  if (typeof body.token !== 'string') return jsonNoStore({ error: 'invalid-token' }, 400);
  try {
    revokeMemberShareLink(options.ledger, body.token, {
      ownerMemberId: owner.memberId,
      now: now(),
    });
    return jsonNoStore({ revoked: true }, 200);
  } catch (error) {
    return mapShareError(error);
  }
}
