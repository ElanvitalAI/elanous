import { actionKey } from './action-receipt.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration, type GraphCapabilityRegistry } from '../capabilities.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { readTuiMemberSession, tuiMemberSessionPath, type TuiMemberSession } from '../../tui/member-session-contract.js';
import type { GeneratedPublishRequest } from '../../nexus/apps/generated-app-publish.js';

export interface AppPublishTransport {
  (appSlug: string, request: GeneratedPublishRequest, signal?: AbortSignal, idempotencyKey?: string): Promise<Record<string, unknown>>;
}
function row(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
/** Private SDK session is host configuration, never a graph argument or serialized secret. */
export function createAppPublishTransport(
  getSession: () => TuiMemberSession | undefined = () => readTuiMemberSession(
    tuiMemberSessionPath(getElanousConfigDir(), process.env.ELANOUS_MEMBER_SESSION_FILE)),
  fetcher: typeof fetch = fetch,
): AppPublishTransport {
  return async (slug, request, signal, idempotencyKey) => {
    const session = getSession();
    if (!session) throw new Error('member app session unavailable');
    const endpoint = new URL('/v1/apps/' + encodeURIComponent(slug) + '/generated-deployment', session.nexusUrl);
    const response = await fetcher(endpoint, {
      method: 'POST', credentials: 'omit', redirect: 'manual',
      headers: {
        authorization: 'Bearer ' + session.sessionToken, 'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: JSON.stringify(request),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('member app operation refused');
    const value = row(await response.json());
    if (!['simulated', 'published', 'undone'].includes(String(value.status))) throw new Error('invalid app operation receipt');
    return value;
  };
}
/** The one line a person reads (notify sends only `text`): the preview link and its expiry, or the public link. */
function withPersonNotice(action: GeneratedPublishRequest['action'], value: Record<string, unknown>): Record<string, unknown> {
  if (action === 'simulate') {
    const until = typeof value.expiresAt === 'string' ? ` · ${value.expiresAt} 까지` : '';
    return { ...value, previewNotice: typeof value.previewUrl === 'string'
      ? `미리보기 링크: ${value.previewUrl}${until} — 확인 뒤 승인해 주세요`
      : '격리 시험은 통과했지만 미리보기 링크가 없습니다 — 링크 없이 승격하지 않습니다' };
  }
  if (action === 'publish') return { ...value, publishNotice: typeof value.resultUrl === 'string'
    ? `공개 링크로 배포했습니다: ${value.resultUrl}` : '배포했습니다' };
  return value;
}

/** Refusal text an expired preview link returns; the preview preset routes it back to build. */
export const PREVIEW_EXPIRED_ERROR = 'rebuild preview: the preview link expired before approval';
/** Refusal text a preview receipt without a link returns (the preset stops instead of promoting unseen). */
export const PREVIEW_MISSING_ERROR = 'no preview link: the preview could not be shown before approval, so nothing is promoted';

export function registerAppPublishProvider(registry: GraphCapabilityRegistry,
  transport: AppPublishTransport = createAppPublishTransport(),
  options: { now?: () => number } = {}): GraphCapabilityRegistry {
  const now = options.now ?? Date.now;
  let result = registry;
  for (const id of ['app.publish@1', 'app-publish.action@1'] as const) result = registerGraphCapabilityContract(result, {
    id, input: { type: 'object', required: ['action'], properties: { action: { type: 'string' }, artifact: { type: 'object' } } },
    output: { type: 'object', properties: { status: { type: 'string' }, resultUrl: { type: 'string' } } },
  });
  return registerGraphCapabilityProviderDeclaration(result, {
    id: 'nexus-member-app-publish', provides: ['app.publish@1', 'app-publish.action@1'], tier: 'free',
    async invoke(context) {
      const owner = context.verifiedOwnerId;
      const graphOwner = row(row(context.graphInput ?? context.input).context).memberId;
      const input = row(context.nodeInput ?? context.input);
      const artifact = row(input.artifact);
      const action = input.action;
      // APP-PUBLISH-PREVIEW-PRESET: `require-preview` is a check with no effect and no transport call — a preview receipt
      // without a link stops the preset before a person is asked to approve something they cannot open.
      if (action === 'require-preview') {
        const receipt = row(input.preview);
        return typeof receipt.previewUrl === 'string' && receipt.previewUrl.trim()
          ? { ok: true, outcome: 'done', result: { status: 'preview-ready' }, evidence: { preview: 'link' } }
          : { ok: true, outcome: 'no-preview', result: { status: 'refused', refusal: PREVIEW_MISSING_ERROR }, evidence: { refused: 'no preview link' } };
      }
      const slug = row(artifact.manifest).slug ?? input.appSlug;
      if (!owner || graphOwner !== owner || input.requireOwner !== owner
        || typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)
        || !['simulate', 'publish', 'undo'].includes(String(action))
        || action !== 'undo' && (artifact.ownerId !== owner || artifact.runId !== context.runId)
        || action === 'publish' && (!input.requirePassingReceipt || typeof input.receipt !== 'string')) {
        return { ok: false, outcome: 'failed', error: 'verified member app artifact required' };
      }
      // APP-PUBLISH-PREVIEW-PRESET E1: a promote that carries its preview receipt (`preview: $preview.result`) with a link
      // expiry is refused once that link expired — the person approved something nobody can open any more.
      // `previewExpiresAt` (a plain field) is read too, so either way of handing the expiry over is checked.
      // A present key is checked whatever its value (an explicit null is not «no expiry»).
      const previewRow = row(input.preview);
      // A promote that carries a preview receipt with no link (Nexus isolated check today) is refused: the preset
      // promises the person saw a preview before approving. Callers that pass no `preview` are unchanged.
      if (action === 'publish' && Object.hasOwn(input, 'preview')
        && (typeof previewRow.previewUrl !== 'string' || !previewRow.previewUrl.trim()))
        return { ok: true, outcome: 'no-preview', result: { status: 'refused', refusal: PREVIEW_MISSING_ERROR },
          evidence: { refused: 'no preview link' } };
      const hasExpiry = Object.hasOwn(previewRow, 'expiresAt') || Object.hasOwn(input, 'previewExpiresAt');
      const previewExpiry = Object.hasOwn(previewRow, 'expiresAt') ? previewRow.expiresAt : input.previewExpiresAt;
      if (action === 'publish' && hasExpiry) {
        const expiresAt = typeof previewExpiry === 'string' ? Date.parse(previewExpiry) : Number.NaN;
        // A routed refusal (no effect happened), so it is an `expired` outcome rather than a provider failure that
        // contract dispatch would mask as contract-exhausted; the preset maps `expired` back to build.
        if (!Number.isFinite(expiresAt) || now() >= expiresAt)
          return { ok: true, outcome: 'expired', result: { status: 'refused', refusal: PREVIEW_EXPIRED_ERROR },
            evidence: { previewExpiresAt: String(previewExpiry), refused: 'rebuild preview' } };
      }
      try {
        const request: GeneratedPublishRequest = {
          action: action as GeneratedPublishRequest['action'],
          runId: action === 'undo' ? String(input.deploymentRunId ?? '') : context.runId,
          ...(action !== 'undo' ? { artifact } : {}),
          ...(input.receipt !== undefined ? { receipt: input.receipt } : {}),
          ...(input.deploymentId !== undefined ? { deploymentId: input.deploymentId } : {}),
        };
        // Nexus binds the approved artifact to this owner, slug and build run.
        // A lost response can retry that same deployment instead of creating a new one.
        const idempotencyKey = actionKey('app-publish', {
          owner, slug, action, runId: request.runId, receipt: request.receipt, deploymentId: request.deploymentId,
        });
        const value = withPersonNotice(request.action, await transport(slug, request, context.signal, idempotencyKey));
        return { ok: true, outcome: 'done', result: value, evidence: {
          ...(value.receipt ? { receipt: value.receipt } : {}),
          ...(value.deploymentId ? { deploymentId: value.deploymentId } : {}),
          idempotencyKey, effectId: value.deploymentId ?? value.receipt,
          runId: request.runId, scope: value.scope,
        } };
      } catch { return { ok: false, outcome: 'failed', error: 'member app publication unavailable or refused' }; }
    },
  });
}
