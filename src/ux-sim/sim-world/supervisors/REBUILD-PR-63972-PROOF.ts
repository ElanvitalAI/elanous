// REBUILD-PR-63972-PROOF — exercises «이 폰으로 할 수 있는 것» (/quick/what) over a real local daemon HTTP server.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { buildWhatRows, readComputerFacts, readPhoneFacts } from '../../../../apps/pwa/src/lib/what-this-phone-can-do';
import { WHAT_THIS_PHONE_CAN_DO_KO } from '../../../../apps/pwa/src/lib/words/what-this-phone-can-do';
import { NON_MENU_SIDEBAR_ROUTES } from '../../../../apps/pwa/src/components/shell/sidebar-non-menu-routes';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63972-PROOF',
  title: '«이 폰으로 할 수 있는 것»: one page that is true for this phone and this computer',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    if (!NON_MENU_SIDEBAR_ROUTES.some((route) => route.href === '/quick/what')) {
      return simWorldFailure('/quick/what is missing from NON_MENU_SIDEBAR_ROUTES', 'non-menu route missing');
    }
    if (WHAT_THIS_PHONE_CAN_DO_KO['What this phone can do'] !== '이 폰으로 할 수 있는 것') {
      return simWorldFailure('Korean title missing for «이 폰으로 할 수 있는 것»', 'missing ko title');
    }
    const quickSource = readFileSync(join(repoRoot, 'apps/pwa/src/components/quick/QuickPage.tsx'), 'utf8');
    if (!quickSource.includes('/quick/what')) {
      return simWorldFailure('QuickPage.tsx does not link to /quick/what', 'missing /quick/what link');
    }
    const pageSource = readFileSync(join(repoRoot, 'apps/pwa/src/app/quick/what/page.tsx'), 'utf8');
    if (!pageSource.includes('WhatThisPhoneCanDoPage')) {
      return simWorldFailure('/quick/what/page.tsx does not render WhatThisPhoneCanDoPage', 'missing page component');
    }

    let mode: 'ready' | 'notYet' = 'ready';
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/v1/actions') {
          return Response.json({ actions: [{ id: 'ask', title: { ko: '물어보기', en: 'Ask' }, kind: 'ask' }, { id: 'bk', title: { ko: '백업', en: 'Backup' }, kind: 'script' }] });
        }
        if (url.pathname === '/v1/quick/texts') {
          return Response.json({ texts: [{ word: 'home', name: '집', text: '서울' }] });
        }
        if (url.pathname === '/v1/quick/links') {
          return Response.json({ links: [{ keyword: 'map', title: '지도', url: 'https://map.example.test/?q={곳}' }] });
        }
        if (url.pathname === '/v1/quick/copied') {
          return mode === 'ready'
            ? Response.json({ enabled: true, entries: [{ id: '1', text: 'hello', when: 1 }] })
            : Response.json({ enabled: false, cannotUse: 'not-on-this-computer-yet', entries: [] });
        }
        return Response.json({}, { status: 404 });
      },
    });

    try {
      const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${server.port}`, token: 'test-token', provider: '' });

      // C1: Phone in Elanous app with finger check + reachable computer
      const appPhone = readPhoneFacts({
        onPhone: true,
        inApp: true,
        canSignFinger: true,
        hasShareApi: false,
        hasClipboardWrite: true,
        hasClipboardRead: true,
        notice: 'granted',
      });
      const readyComputer = await readComputerFacts(client, true);
      const readyRows = buildWhatRows(appPhone, readyComputer);
      ctx.recorder.event('what.app-ready', { rows: readyRows });

      if (readyRows.find((r) => r.id === 'phone.approve')?.can !== true) {
        return simWorldFailure('expected phone.approve=true inside Elanous app with finger', JSON.stringify(readyRows));
      }
      if (readyRows.find((r) => r.id === 'computer.copied')?.can !== true) {
        return simWorldFailure('expected computer.copied=true when collecting', JSON.stringify(readyRows));
      }

      // E1a: Phone in web browser without finger + computer where copied-collection is not-on-this-computer-yet
      mode = 'notYet';
      const browserPhone = readPhoneFacts({
        onPhone: true,
        inApp: false,
        canSignFinger: false,
        hasShareApi: false,
        hasClipboardWrite: true,
        hasClipboardRead: false,
        notice: 'default',
      });
      const notYetComputer = await readComputerFacts(client, true);
      const notYetRows = buildWhatRows(browserPhone, notYetComputer);
      ctx.recorder.event('what.browser-not-yet', { rows: notYetRows });

      if (notYetRows.find((r) => r.id === 'phone.where')?.can !== false) {
        return simWorldFailure('expected phone.where=false in mobile browser', JSON.stringify(notYetRows));
      }
      if (notYetRows.find((r) => r.id === 'phone.approve')?.can !== false) {
        return simWorldFailure('expected phone.approve=false without finger', JSON.stringify(notYetRows));
      }
      if (notYetRows.find((r) => r.id === 'computer.copied')?.can !== false) {
        return simWorldFailure('expected computer.copied=false when notYet', JSON.stringify(notYetRows));
      }

      // E1b: Unreachable computer reports honestly without fabricating capability rows
      server.stop(true);
      const awayComputer = await readComputerFacts(client, true);
      const awayRows = buildWhatRows(appPhone, awayComputer);
      ctx.recorder.event('what.computer-away', { rows: awayRows });

      if (awayComputer.reached !== false) {
        return simWorldFailure('expected reached=false when computer unreachable', JSON.stringify(awayComputer));
      }
      if (awayRows.find((r) => r.id === 'computer.connection')?.can !== false) {
        return simWorldFailure('expected computer.connection=false when unreachable', JSON.stringify(awayRows));
      }
      if (awayRows.some((r) => r.id === 'computer.actions')) {
        return simWorldFailure('must not fabricate computer capability rows when unreachable', JSON.stringify(awayRows));
      }

      return { ok: true };
    } finally {
      server.stop(true);
    }
  },
}];
