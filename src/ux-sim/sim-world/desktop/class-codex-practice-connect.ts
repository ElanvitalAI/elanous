// Real setup → Electron window load → bundled renderer → Disconnect IPC. Only Electron and the relay are synthetic.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { last, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import { GrantScreenOpener, type GrantScreenWindowLike } from '../../../../apps/desktop/src/credit-redeem/grant-screen-window.js';
import { checkedBenefits } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { desktopPracticeFor, firstRunCodePreview, firstRunCodeRedeem, registerCodeIpc } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import type { ClassLlmSetup, CodexSetupDeps } from '../../../kit/compute-grant/codex-setup.js';

export async function practiceScene(root: string, codex: CodexSetupDeps, llm: ClassLlmSetup, code: string, bundle: boolean) {
  const base = join(import.meta.dir, '../../../../apps/desktop/src/credit-redeem');
  const build = await Bun.build({ entrypoints: [join(base, 'renderer.ts')], target: 'browser', format: 'iife' });
  assert.ok(build.success, String(build.logs));
  const htmlPath = join(base, 'grant-screen.html');
  const dom = new JSDOM(readFileSync(htmlPath, 'utf8'), { runScripts: 'outside-only' });
  const w = world({}, { win: true });
  const relay = new URL(llm.apiBase).origin;
  const end = new Date(Date.now() + 86400000).toISOString();
  const badge = { from: 'Workshop', jobs: ['llm-key'], left: '$1.75', until: end };
  const model = { seat: 'model', grant: 'chat', token: llm.key, badge, llm: { ...llm, limit: '$2.00', expiresAt: end, via: 'relay' },
    benefit: { kind: 'provider-credential', name: badge.from, until: end } };
  const tools = { seat: 'tools', grant: 'tools', token: 'synthetic-tools', badge: { ...badge, jobs: ['image-to-3d-meshy'] },
    benefit: { kind: 'credits', name: badge.from, until: end } };
  let redeemed = 0;
  const released = new Set<string>();
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    switch (new URL(String(url)).pathname) {
      case '/v1/grant/preview': return Response.json({ offer: bundle ? badge : tools.badge });
      case '/v1/grant/redeem': redeemed++; return Response.json(bundle ? { ...model, seats: [model, tools] } : tools);
      case '/v1/grant/me': return Response.json({ badge: { ...badge, left: '$1.25' } });
      case '/v1/grant/release': {
        const auth = new Headers(init?.headers).get('authorization');
        if (auth === 'Bearer ' + model.token) released.add('model');
        if (auth === 'Bearer ' + tools.token) released.add('tools');
        return Response.json({ released: true });
      }
      default: throw Error('unexpected request');
    }
  };
  const entry = join(root, 'entry.cjs');
  writeFileSync(entry, '');
  const practice = desktopPracticeFor({ located: { entry, command: join(root, 'Elanous.exe') }, codex, fetch });
  const userDataDir = join(root, 'userData');
  const optionsFor = () => ({ userDataDir, install: 'install-0000', relay, locale: 'en' as const, ctx: { codex }, fetch });
  const events = new Map<string, () => void>();
  let deliver: (value: unknown) => Promise<void>;
  let delivered: Promise<void> | undefined;
  const opener = new GrantScreenOpener({ htmlPath, preloadPath: '', createWindow: () => ({
    isDestroyed: () => false, on() {}, loadFile: async () => {},
    webContents: { id: 7, setWindowOpenHandler() {}, on: (name: string, cb: () => void) => events.set(name, cb),
      send: (channel: string, value: unknown) => {
        assert.equal(channel, 'elanous:grant:link');
        assert.ok(!JSON.stringify(value).includes(llm.key));
        delivered = deliver(value);
      } },
  } as unknown as GrantScreenWindowLike) });
  const handlers = new Map<string, (...args: any[]) => unknown>();
  registerCodeIpc({ ipcMain: { handle: (k, fn) => handlers.set(k, fn) }, owns: id => opener.owns(id), optionsFor, practice,
    disconnected: value => w.setup.practiceDisconnected(value) });
  const invoke = (op: string, value: string) => handlers.get('elanous:practice:' + op)!({ sender: { id: 7 } }, value);
  Object.assign(dom.window, { elanousGrant: {
    onGrantLink: (cb: typeof deliver) => { deliver = cb; },
    practiceStatus: (value: string) => invoke('status', value),
    disconnectPractice: (value: string) => invoke('disconnect', value),
    listCodes: () => checkedBenefits({ userDataDir, fetch, codex }),
  } });
  w.deps.previewCode = firstRunCodePreview(optionsFor, relay);
  w.deps.redeemCode = firstRunCodeRedeem(optionsFor, relay, practice);
  w.deps.showPractice = (value, details) => opener.openPractice(value, details);
  const started = w.setup.start();
  try {
    await until(() => !!last(w).aiList);
    await w.setup.answerAiCode(code);
    assert.equal(opener.isOpen(), false);
    await w.setup.answerAiCodeConfirm();
    assert.equal(redeemed, 1);
    assert.equal(opener.isOpen(), bundle);
    if (!bundle) return;
    assert.equal(delivered, undefined);
    const config = readFileSync(join(codex.env!.CODEX_HOME!, 'config.toml'), 'utf8');
    assert.ok(config.includes(llm.providerId) && config.includes(llm.model) && config.includes(JSON.stringify(entry)));
    assert.ok(!config.includes(llm.key) && !config.includes(tools.token));
    dom.window.eval(await build.outputs[0]!.text());
    events.get('did-finish-load')!();
    await delivered;
    const card = dom.window.document.getElementById('card')!;
    assert.ok(card.textContent!.includes('Credit left · $1.75'));
    assert.match(card.textContent!, /Codex · ✓ connected/);
    assert.ok(card.textContent!.includes(llm.model));
    assert.match(card.textContent!, /3D tool · ✓ ready/);
    assert.ok(!card.innerHTML.includes(llm.key) && !card.innerHTML.includes(code));
    await until(() => card.textContent!.includes('Credit left · $1.25'));
    card.querySelector<HTMLButtonElement>('#disconnect')!.click();
    await until(() => !last(w).aiList?.codeApplied);
    await w.setup.codeRefresh;
    assert.deepEqual(released, new Set(['tools', 'model']));
    assert.equal(redeemed, 1);
  } finally {
    dom.window.close();
    w.setup.answerAiContinue();
    await started;
  }
}
