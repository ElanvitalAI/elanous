// APP-GITHUB-APP (0.4.19 · 내부 문서 `app-source-and-git` §6a ⑤):
// Verifies GitHub App install URL, per-app repository auto-provisioning, installation token refresh/revoke,
// HMAC-SHA256 webhook verification & idempotency, push -> simulation preview, PR -> `-pr<n>` preview,
// merged PR -> production promotion (gated on simulation), and disconnect preserving Nexus as canonical.

import { describe, expect, test } from 'bun:test';
import {
  buildGithubAppInstallUrl,
  disconnectAppGithubLink,
  formatPrPreviewSlug,
  GithubInstallationTokenManager,
  handleGithubAppWebhook,
  provisionAppGithubRepository,
  signGithubWebhookPayload,
  type GithubWebhookPayload,
} from './app-github-app.js';

describe('APP-GITHUB-APP (0.4.19): bidirectional GitHub App sync & Nexus canonical disconnect', () => {
  test('builds install link, auto-provisions per-app repo, and refreshes/revokes installation tokens', async () => {
    const url = buildGithubAppInstallUrl({
      githubAppSlug: 'elanous-apps',
      appSlug: 'booth-studio',
      stateToken: 'csrf-state-123',
    });
    expect(url).toContain('https://github.com/apps/elanous-apps/installations/new');
    expect(url).toContain('state=csrf-state-123');
    expect(url).toContain('suggested_target_app=booth-studio');

    let provisionedName = '';
    const { link, repoCreated } = await provisionAppGithubRepository({
      appSlug: 'booth-studio',
      ownerId: 'usr-1',
      ownerAccount: 'acme-design',
      installationId: 'inst-42',
      nexusHeadSha: 'aaaa1111bbbb2222',
      createRepo: (fullName) => {
        provisionedName = fullName;
        return { repository: fullName, defaultBranch: 'main', created: true };
      },
    });
    expect(repoCreated).toBe(true);
    expect(provisionedName).toBe('acme-design/elanous-app-booth-studio');
    expect(link.nexusIsCanonical).toBe(true);
    expect(link.status).toBe('connected');

    let fetches = 0;
    const refreshMarginMs = 60_000; // Source: 내부 문서 `app-source-and-git` §6a ⑤ (token refresh margin)
    const tokenMgr = new GithubInstallationTokenManager({
      refreshMarginMs,
      provider: () => {
        fetches++;
        return { token: `ghs_ephemeral_${fetches}`, expiresAtMs: 1_000_000 + fetches * 300_000 };
      },
    });
    const t1 = await tokenMgr.getToken('inst-42', 1_000_000);
    const t2 = await tokenMgr.getToken('inst-42', 1_100_000); // cached
    const t3 = await tokenMgr.getToken('inst-42', 1_260_000); // within refresh margin -> refreshed
    expect(t1.token).toBe('ghs_ephemeral_1');
    expect(t2.token).toBe('ghs_ephemeral_1');
    expect(t3.token).toBe('ghs_ephemeral_2');
    expect(fetches).toBe(2);
  });

  test('verifies webhook HMAC, handles push preview, PR -pr<n> preview, merged PR promotion, and canonical disconnect', async () => {
    const webhookSecret = 'whsec-synthetic-test-only';
    const { link } = await provisionAppGithubRepository({
      appSlug: 'booth-studio',
      ownerId: 'usr-1',
      ownerAccount: 'acme-design',
      installationId: 'inst-42',
      nexusHeadSha: '1111111aaaaaaa',
      createRepo: (fullName) => ({ repository: fullName, defaultBranch: 'main', created: true }),
    });

    const seen = new Set<string>();
    const promoted: string[] = [];
    const tornDown: string[] = [];

    const sendWebhook = async (deliveryId: string, payload: GithubWebhookPayload, targetLink = link, badSig = false) => {
      const rawBody = JSON.stringify(payload);
      const signatureHeader = badSig ? 'sha256=0000000000000000' : signGithubWebhookPayload(rawBody, webhookSecret);
      return handleGithubAppWebhook({
        link: targetLink,
        deliveryId,
        rawBody,
        signatureHeader,
        webhookSecret,
        seenDeliveryIds: seen,
        runSimulation: ({ commitSha, previewSlug }) => ({
          passed: !commitSha.startsWith('bad'),
          receiptDigest: `rcpt-${commitSha.slice(0, 7)}`,
          previewUrl: previewSlug ? `https://${previewSlug}.preview.local` : undefined,
        }),
        onPromoteProduction: ({ commitSha }) => {
          promoted.push(commitSha);
        },
        onTeardownPreview: (slug) => {
          tornDown.push(slug);
        },
      });
    };

    // 1. Bad signature rejected
    const bad = await sendWebhook(
      'del-0',
      { event: 'push', repository: link.repository, installationId: 'inst-42', ref: 'refs/heads/main', afterSha: '2222222bbbbbbb' },
      link,
      true,
    );
    expect(bad.ok).toBe(false);
    expect(bad.reason).toBe('invalid-signature');

    // 2. Push webhook -> simulation preview (+ duplicate delivery ignored)
    const pushRes = await sendWebhook('del-1', {
      event: 'push',
      repository: link.repository,
      installationId: 'inst-42',
      ref: 'refs/heads/feat-ui',
      afterSha: '2222222bbbbbbb',
    });
    expect(pushRes.ok).toBe(true);
    expect(pushRes.action).toBe('simulation_preview');
    expect(pushRes.previewSlug).toBe('booth-studio-preview-2222222');

    const dupRes = await sendWebhook('del-1', {
      event: 'push',
      repository: link.repository,
      installationId: 'inst-42',
      ref: 'refs/heads/feat-ui',
      afterSha: '2222222bbbbbbb',
    });
    expect(dupRes.ignored).toBe(true);
    expect(dupRes.reason).toBe('duplicate-delivery');

    // 3. PR opened -> `-pr<n>` preview
    const prOpen = await sendWebhook('del-2', {
      event: 'pull_request',
      repository: link.repository,
      installationId: 'inst-42',
      action: 'opened',
      prNumber: 7,
      headSha: '3333333ccccccc',
      baseBranch: 'main',
      merged: false,
    });
    expect(prOpen.ok).toBe(true);
    expect(prOpen.action).toBe('pr_preview');
    expect(prOpen.previewSlug).toBe(formatPrPreviewSlug('booth-studio', 7));
    expect(prOpen.previewSlug).toBe('booth-studio-pr7');

    // 4. Merged PR with failing simulation -> blocked from production
    const badMerge = await sendWebhook('del-3', {
      event: 'pull_request',
      repository: link.repository,
      installationId: 'inst-42',
      action: 'closed',
      prNumber: 8,
      headSha: 'bad9999fffffff',
      baseBranch: 'main',
      merged: true,
    });
    expect(badMerge.ok).toBe(false);
    expect(badMerge.reason).toBe('simulation-failed');
    expect(promoted).toEqual([]);

    // 5. Merged PR with passing simulation -> promotes production & tears down PR preview
    const goodMerge = await sendWebhook('del-4', {
      event: 'pull_request',
      repository: link.repository,
      installationId: 'inst-42',
      action: 'closed',
      prNumber: 7,
      headSha: '4444444ddddddd',
      baseBranch: 'main',
      merged: true,
    });
    expect(goodMerge.ok).toBe(true);
    expect(goodMerge.action).toBe('promote_production');
    expect(promoted).toEqual(['4444444ddddddd']);
    expect(tornDown).toEqual(['booth-studio-pr7']);
    expect(goodMerge.updatedLink?.nexusHeadSha).toBe('4444444ddddddd');

    // 6. Disconnect -> Nexus copy stays canonical, token revoked, future webhooks blocked
    const tokenMgr = new GithubInstallationTokenManager({
      refreshMarginMs: 1_000, // Source: 내부 문서 `app-source-and-git` §6a ⑤ (test token manager)
      provider: () => ({ token: 'ghs_live', expiresAtMs: 9_999_999 }),
    });
    await tokenMgr.getToken('inst-42', 100);
    expect(tokenMgr.hasCachedToken('inst-42')).toBe(true);

    const disconnected = disconnectAppGithubLink({
      link: goodMerge.updatedLink!,
      tokenManager: tokenMgr,
      now: '2026-12-01T13:00:00Z',
    });
    expect(disconnected.status).toBe('disconnected');
    expect(disconnected.nexusIsCanonical).toBe(true);
    expect(disconnected.nexusHeadSha).toBe('4444444ddddddd');
    expect(tokenMgr.hasCachedToken('inst-42')).toBe(false);

    const afterDisconnect = await sendWebhook(
      'del-5',
      { event: 'push', repository: link.repository, installationId: 'inst-42', ref: 'refs/heads/main', afterSha: '5555555eeeeeee' },
      disconnected,
    );
    expect(afterDisconnect.ok).toBe(false);
    expect(afterDisconnect.reason).toBe('app-disconnected');
  });
});
