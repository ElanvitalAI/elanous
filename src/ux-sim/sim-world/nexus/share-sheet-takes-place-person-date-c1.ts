import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createSession, loadSession } from '../../../session/index.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/${file}`, import.meta.url)));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARE-SHEET-TAKES-PLACE-PERSON-DATE-C1',
  title: 'Share preview names locations, contacts, calendar entries, and the first three of ten contacts',
  async run(ctx) {
    const previousRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    try {
      const { createElement } = pwa('react');
      const { renderToStaticMarkup } = pwa('react-dom/server');
      const { DaemonContext } = page('components/providers/DaemonProvider.tsx');
      const { SharedCards } = page('components/share/SharedCards.tsx');
      const share = async (key: string, things: readonly Record<string, unknown>[]) => {
        const chat = createSession({ title: key, origin: 'pwa' });
        const request = new Request('http://127.0.0.1/v1/share', {
          method: 'POST',
          headers: { authorization: 'Bearer owner' },
          body: JSON.stringify({ key, to: { kind: 'chat', id: chat.id }, things }),
        });
        const response = await routeRequest(request, { metaApi: { noAuth: false, bearerToken: 'owner' } } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        assert.equal(response?.status, 200, `${key} must enter the real share door`);
        const message = String(loadSession(chat.id)!.messages.at(-1)!.content);
        const { readShared } = await import('../../../share/shared-thing.js');
        const shared = readShared(message);
        assert.ok(shared, `${key} must be readable after the share door`);
        return { shared: shared.things, chat };
      };

      const c1 = await share(`scene-c1-${ctx.engine}-${ctx.seed}`, [
        { kind: 'page', title: 'Blue Cafe', url: 'https://maps.apple.com/?q=Blue+Cafe&address=12+Main+Street' },
        { kind: 'person', title: 'Alex Kim', text: 'Email: alex@example.test' },
        { kind: 'date', title: 'Planning review', text: 'Start: 2028-01-01 13:00:00Z\nEnd: 2028-01-01 14:00:00Z\nLocation: Room 12' },
      ]);
      assert.deepEqual(c1.shared.map((thing) => thing.kind), ['place', 'person', 'date'], 'C1 keeps the three types distinct before display');
      const c1Markup = renderToStaticMarkup(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '' }, client: {} } }, createElement(SharedCards, { things: c1.shared, mine: false })));
      for (const literal of ['data-kind="place"', 'data-kind="person"', 'data-kind="date"', 'Blue Cafe', 'Alex Kim', 'Planning review']) {
        assert.ok(c1Markup.includes(literal), `C1 preview must show ${literal}`);
      }

      // source: docs/goal-context/README.md
      const contacts = Array.from({ length: 10 }, (_, index) => ({
        kind: 'person',
        title: `Contact ${index + 1}`,
        text: `Phone: 010-0000-${String(index + 1).padStart(4, '0')}`,
      }));
      const c2 = await share(`scene-c2-${ctx.engine}-${ctx.seed}`, contacts);
      assert.equal(c2.shared.length, 10, 'C2 keeps all ten contacts at the share boundary');
      // source: docs/goal-context/README.md
      assert.deepEqual(c2.shared.slice(0, 3).map((thing) => thing.title), ['Contact 1', 'Contact 2', 'Contact 3'], 'C2 preserves the first three contacts in order');
      assert.equal(c2.shared.slice(3).length, 7, 'C2 has seven contacts after the first three');
      const c2Markup = renderToStaticMarkup(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '' }, client: {} } }, createElement(SharedCards, { things: c2.shared, mine: false })));
      for (const literal of ['Contact 1', 'Contact 2', 'Contact 3']) assert.ok(c2Markup.includes(literal), `C2 preview must include ${literal}`);
      const swiftSharePath = 'apps/ios/ElanousiOS/ShareExtension/ShareViewController.swift';
      const swiftShareSource = typeof ctx.readProduct === 'function'
        ? ctx.readProduct(swiftSharePath)
        : readFileSync(join(process.cwd(), swiftSharePath), 'utf8');
      assert.ok(swiftShareSource.includes('model.things.prefix(3)'), 'C2 share preview shows only the first three contacts');
      assert.ok(swiftShareSource.includes('Text("and \\(model.things.count - 3) more")'), 'C2 share preview states how many contacts remain');
      assert.ok(swiftShareSource.includes('PreviewAccessibilityLabel(label: previewAccessibilityLabel, isEnabled: !model.things.isEmpty)'), 'empty share states keep their child accessibility text');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'share preview types and ten-contact boundary');
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousRoot;
    }
  },
}];
