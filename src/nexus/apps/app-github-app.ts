// APP-GITHUB-APP (0.4.19 · 내부 문서 `app-source-and-git` §6a ⑤):
// Bidirectional GitHub App integration for Nexus apps (zero new dependencies):
// - GitHub App install URL with CSRF state binding & per-app repository auto-provisioning.
// - Short-lived installation token manager with refresh & revoke on disconnect.
// - Constant-time HMAC-SHA256 webhook verification + delivery idempotency:
//   * push webhook -> simulation preview
//   * pull_request open/sync -> `-pr<n>` preview environment
//   * pull_request merged to default branch -> production promotion (gated on simulation pass)
//   * pull_request closed unmerged -> PR preview teardown
// - Disconnect leaves the Nexus copy as canonical (`nexusIsCanonical: true`) with zero data loss.

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface AppGithubLink {
  readonly appSlug: string;
  readonly ownerId: string;
  readonly installationId: string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly status: 'connected' | 'disconnected';
  readonly nexusIsCanonical: true;
  readonly nexusHeadSha: string;
  readonly connectedAt: string;
  readonly disconnectedAt?: string;
}

export interface GithubInstallationToken {
  readonly token: string;
  readonly expiresAtMs: number;
}

export interface GithubRepoProvisionResult {
  readonly repository: string;
  readonly defaultBranch: string;
  readonly created: boolean;
}

export interface GithubAppSimulationResult {
  readonly passed: boolean;
  readonly receiptDigest: string;
  readonly previewUrl?: string;
}

export type GithubWebhookPayload =
  | {
      readonly event: 'push';
      readonly repository: string;
      readonly installationId: string;
      readonly ref: string;
      readonly afterSha: string;
    }
  | {
      readonly event: 'pull_request';
      readonly repository: string;
      readonly installationId: string;
      readonly action: 'opened' | 'synchronize' | 'reopened' | 'closed';
      readonly prNumber: number;
      readonly headSha: string;
      readonly baseBranch: string;
      readonly merged: boolean;
    };

export interface GithubWebhookOutcome {
  readonly ok: boolean;
  readonly ignored?: boolean;
  readonly reason?:
    | 'invalid-signature'
    | 'duplicate-delivery'
    | 'app-disconnected'
    | 'repository-mismatch'
    | 'installation-mismatch'
    | 'simulation-failed';
  readonly action?:
    | 'simulation_preview'
    | 'pr_preview'
    | 'promote_production'
    | 'teardown_pr_preview';
  readonly previewSlug?: string;
  readonly commitSha?: string;
  readonly simulationReceipt?: GithubAppSimulationResult;
  readonly updatedLink?: AppGithubLink;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function buildGithubAppInstallUrl(opts: {
  readonly githubAppSlug: string;
  readonly appSlug: string;
  readonly stateToken: string;
}): string {
  if (!SLUG_RE.test(opts.githubAppSlug) || !SLUG_RE.test(opts.appSlug) || !opts.stateToken.trim()) {
    throw new Error('invalid github app install parameters');
  }
  const params = new URLSearchParams({
    state: opts.stateToken,
    suggested_target_app: opts.appSlug,
  });
  return `https://github.com/apps/${opts.githubAppSlug}/installations/new?${params.toString()}`;
}

export function deriveAppGithubRepoName(ownerAccount: string, appSlug: string): string {
  const cleanOwner = ownerAccount.trim().replace(/[^a-zA-Z0-9-]/g, '');
  if (!cleanOwner || !SLUG_RE.test(appSlug)) {
    throw new Error('invalid ownerAccount or appSlug');
  }
  return `${cleanOwner}/elanous-app-${appSlug}`;
}

export function formatPrPreviewSlug(appSlug: string, prNumber: number): string {
  if (!SLUG_RE.test(appSlug) || !Number.isInteger(prNumber) || prNumber < 1) {
    throw new Error('invalid appSlug or prNumber');
  }
  return `${appSlug}-pr${prNumber}`;
}

export class GithubInstallationTokenManager {
  readonly #cache = new Map<string, GithubInstallationToken>();
  readonly #provider: (installationId: string) => Promise<GithubInstallationToken> | GithubInstallationToken;
  readonly #refreshMarginMs: number;

  constructor(opts: {
    readonly provider: (installationId: string) => Promise<GithubInstallationToken> | GithubInstallationToken;
    readonly refreshMarginMs: number;
  }) {
    this.#provider = opts.provider;
    this.#refreshMarginMs = opts.refreshMarginMs;
  }

  async getToken(installationId: string, nowMs: number): Promise<GithubInstallationToken> {
    const existing = this.#cache.get(installationId);
    if (existing && existing.expiresAtMs - nowMs > this.#refreshMarginMs) {
      return existing;
    }
    const fresh = await this.#provider(installationId);
    this.#cache.set(installationId, fresh);
    return fresh;
  }

  revoke(installationId: string): boolean {
    return this.#cache.delete(installationId);
  }

  hasCachedToken(installationId: string): boolean {
    return this.#cache.has(installationId);
  }
}

export async function provisionAppGithubRepository(opts: {
  readonly appSlug: string;
  readonly ownerId: string;
  readonly ownerAccount: string;
  readonly installationId: string;
  readonly nexusHeadSha: string;
  readonly createRepo: (repoFullName: string) => Promise<GithubRepoProvisionResult> | GithubRepoProvisionResult;
  readonly now?: string;
}): Promise<{ readonly link: AppGithubLink; readonly repoCreated: boolean }> {
  const targetRepo = deriveAppGithubRepoName(opts.ownerAccount, opts.appSlug);
  const provisioned = await opts.createRepo(targetRepo);
  const link: AppGithubLink = {
    appSlug: opts.appSlug,
    ownerId: opts.ownerId,
    installationId: opts.installationId,
    repository: provisioned.repository,
    defaultBranch: provisioned.defaultBranch,
    status: 'connected',
    nexusIsCanonical: true,
    nexusHeadSha: opts.nexusHeadSha,
    connectedAt: opts.now ?? new Date().toISOString(),
  };
  return { link, repoCreated: provisioned.created };
}

export function signGithubWebhookPayload(rawBody: string, secret: string): string {
  const digest = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function verifyGithubWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=') || !secret) {
    return false;
  }
  const expected = signGithubWebhookPayload(rawBody, secret);
  const a = Buffer.from(signatureHeader, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function handleGithubAppWebhook(opts: {
  readonly link: AppGithubLink;
  readonly deliveryId: string;
  readonly rawBody: string;
  readonly signatureHeader: string | undefined;
  readonly webhookSecret: string;
  readonly seenDeliveryIds: Set<string>;
  readonly runSimulation: (input: {
    readonly appSlug: string;
    readonly commitSha: string;
    readonly previewSlug?: string;
  }) => Promise<GithubAppSimulationResult> | GithubAppSimulationResult;
  readonly onPromoteProduction?: (input: {
    readonly appSlug: string;
    readonly commitSha: string;
    readonly receiptDigest: string;
  }) => Promise<void> | void;
  readonly onTeardownPreview?: (previewSlug: string) => Promise<void> | void;
}): Promise<GithubWebhookOutcome> {
  if (!verifyGithubWebhookSignature(opts.rawBody, opts.signatureHeader, opts.webhookSecret)) {
    return { ok: false, reason: 'invalid-signature' };
  }
  if (opts.seenDeliveryIds.has(opts.deliveryId)) {
    return { ok: true, ignored: true, reason: 'duplicate-delivery' };
  }
  if (opts.link.status !== 'connected') {
    return { ok: false, ignored: true, reason: 'app-disconnected' };
  }

  const payload = JSON.parse(opts.rawBody) as GithubWebhookPayload;
  if (payload.repository !== opts.link.repository) {
    return { ok: false, ignored: true, reason: 'repository-mismatch' };
  }
  if (payload.installationId !== opts.link.installationId) {
    return { ok: false, ignored: true, reason: 'installation-mismatch' };
  }

  opts.seenDeliveryIds.add(opts.deliveryId);

  if (payload.event === 'push') {
    const previewSlug = `${opts.link.appSlug}-preview-${payload.afterSha.slice(0, 7)}`;
    const simulationReceipt = await opts.runSimulation({
      appSlug: opts.link.appSlug,
      commitSha: payload.afterSha,
      previewSlug,
    });
    return {
      ok: simulationReceipt.passed,
      reason: simulationReceipt.passed ? undefined : 'simulation-failed',
      action: 'simulation_preview',
      previewSlug,
      commitSha: payload.afterSha,
      simulationReceipt,
      updatedLink: { ...opts.link, nexusHeadSha: payload.afterSha },
    };
  }

  const prPreviewSlug = formatPrPreviewSlug(opts.link.appSlug, payload.prNumber);

  if (payload.action === 'closed') {
    if (payload.merged && payload.baseBranch === opts.link.defaultBranch) {
      const simulationReceipt = await opts.runSimulation({
        appSlug: opts.link.appSlug,
        commitSha: payload.headSha,
      });
      if (!simulationReceipt.passed) {
        return {
          ok: false,
          reason: 'simulation-failed',
          action: 'promote_production',
          commitSha: payload.headSha,
          simulationReceipt,
        };
      }
      await opts.onPromoteProduction?.({
        appSlug: opts.link.appSlug,
        commitSha: payload.headSha,
        receiptDigest: simulationReceipt.receiptDigest,
      });
      await opts.onTeardownPreview?.(prPreviewSlug);
      return {
        ok: true,
        action: 'promote_production',
        previewSlug: prPreviewSlug,
        commitSha: payload.headSha,
        simulationReceipt,
        updatedLink: { ...opts.link, nexusHeadSha: payload.headSha },
      };
    }

    await opts.onTeardownPreview?.(prPreviewSlug);
    return {
      ok: true,
      action: 'teardown_pr_preview',
      previewSlug: prPreviewSlug,
      commitSha: payload.headSha,
    };
  }

  // PR opened / synchronize / reopened -> `-pr<n>` preview deployment
  const simulationReceipt = await opts.runSimulation({
    appSlug: opts.link.appSlug,
    commitSha: payload.headSha,
    previewSlug: prPreviewSlug,
  });
  return {
    ok: simulationReceipt.passed,
    reason: simulationReceipt.passed ? undefined : 'simulation-failed',
    action: 'pr_preview',
    previewSlug: prPreviewSlug,
    commitSha: payload.headSha,
    simulationReceipt,
  };
}

export function disconnectAppGithubLink(opts: {
  readonly link: AppGithubLink;
  readonly tokenManager?: GithubInstallationTokenManager;
  readonly now?: string;
}): AppGithubLink {
  opts.tokenManager?.revoke(opts.link.installationId);
  // Disconnect keeps Nexus copy canonical with its exact head SHA intact (내부 문서 `app-source-and-git` §6a ⑤)
  return {
    ...opts.link,
    status: 'disconnected',
    nexusIsCanonical: true,
    disconnectedAt: opts.now ?? new Date().toISOString(),
  };
}
