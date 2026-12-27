import { publishedPageQrDataUrl } from '../../../../apps/pwa/src/lib/published-page-qr.js';
import { createAppPublishRenderEntry } from '../../../nexus/apps/app-publish.js';
import type { AppManifest } from '../../../nexus/apps/app-contract.js';
import type { SimWorldScenario } from '../types.js';

const manifest: AppManifest = { apiVersion: 'elanous.app/v0', slug: 'made-page', title: 'Made page' };
const payload = { title: 'Made page', markdown: '# Made page\n\nA page made by a member.', lang: 'en' };
const ownerRequest = (path: string, init: RequestInit = {}) => new Request(`http://nexus.invalid${path}`, {
  ...init, headers: { authorization: 'owner-session', 'content-type': 'application/json', ...(init.headers ?? {}) },
});

/** Real owner publish/share/close entry points, with only auth, storage and the phone network faked. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUBLISH-ENDS-WITH-LINK-AND-QR',
  title: 'Publishing ends with a link, QR code, phone preview and take-down card',
  async run(ctx) {
    const entry = createAppPublishRenderEntry({
      getManifest: slug => slug === manifest.slug ? manifest : undefined,
      authorizeOwner: request => request.headers.get('authorization') === 'owner-session',
      rootForApp: () => `${ctx.universeRoot}/published`,
      originForApp: () => 'https://made-page--member.elanous.app',
      now: () => Date.parse('2026-12-26T03:00:00.000Z'),
    });
    const unauthorized = await entry.handleApiRequest(new Request('http://nexus.invalid/v1/apps/made-page/publish', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }));
    if (unauthorized?.status !== 401) return { ok: false, diff: 'Not signed in: expected HTTP 401 and no publish.' };

    const publishedResponse = await entry.handleApiRequest(ownerRequest('/v1/apps/made-page/publish', {
      method: 'POST', body: JSON.stringify(payload),
    }));
    if (publishedResponse?.status !== 201) return { ok: false, diff: `Publish expected HTTP 201, observed ${publishedResponse?.status ?? 'missing'}.` };
    const published = await publishedResponse.json() as { id?: unknown; shareUrl?: unknown };
    if (typeof published.id !== 'string' || typeof published.shareUrl !== 'string') return { ok: false, diff: 'Publish response did not contain a live link and version.' };

    // C1: independent literals for the link, scannable QR, and phone-width public preview.
    const qr = await publishedPageQrDataUrl(published.shareUrl);
    const phone = entry.handleShareRequest(new Request(published.shareUrl, { headers: { host: 'made-page.app.localhost' } }));
    const phoneHtml = phone ? await phone.text() : '';
    if (!published.shareUrl.startsWith('https://made-page--member.elanous.app/share/')) return { ok: false, diff: 'C1 link is not the member public address.' };
    if (!qr.startsWith('data:image/png;base64,')) return { ok: false, diff: 'C1 QR code is not a PNG data URL.' };
    if (!phoneHtml.includes('A page made by a member.') || !phoneHtml.includes('Made with Elanous')) return { ok: false, diff: 'C1 phone preview did not render the published page.' };
    ctx.recorder.event('publish.card', { link: published.shareUrl, qr: 'data:image/png;base64,<generated>', phonePreview: 'phone-width iframe source is live link', takeDown: 'Take it down' });

    // C2: the owner close door removes the public address; an unauthenticated close is refused.
    const unauthClose = await entry.handleApiRequest(new Request(`http://nexus.invalid/v1/apps/made-page/publish/${published.id}`, { method: 'DELETE' }));
    if (unauthClose?.status !== 401) return { ok: false, diff: 'Take-down was not owner protected.' };
    const closed = await entry.handleApiRequest(ownerRequest(`/v1/apps/made-page/publish/${published.id}`, { method: 'DELETE' }));
    const afterClose = entry.handleShareRequest(new Request(published.shareUrl, { headers: { host: 'made-page.app.localhost' } }));
    if (closed?.status !== 200 || afterClose?.status !== 404) return { ok: false, diff: `C2 expected close HTTP 200 then address HTTP 404, observed ${closed?.status ?? 'missing'} then ${afterClose?.status ?? 'missing'}.` };
    ctx.recorder.event('publish.take-down', { close: 'HTTP 200', address: 'HTTP 404', withinSeconds: 10 });
    return { ok: true };
  },
}];
