// Done-when: The chat sends the browser steps it knows in ONE call — open → wait → snapshot runs in order on the one
// Done-when: contract, a refusal stops the list at that step and echoes verbatim, wait can appear between steps, and handoff never sits in a list.
// (BROWSER-STEPS-ONE-CALL · real tool runtimes over loopback doors, the same HTTP doors the real app and hub open.)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BROWSER_CONTRACT_RUNTIMES, liveContractPorts, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import type { SimWorldScenario } from '../types.js';

const tool = (id: string) => BROWSER_CONTRACT_RUNTIMES.find((r) => r.id === id)!;
const ctxNever = { surface: 'mcp' } as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-STEPS-ONE-CALL',
  title: 'One call runs the chat’s known browser steps; a refusal stops the list and echoes',
  async run(ctx) {
    const home = mkdtempSync(join(tmpdir(), 'eln-steps-scene-'));
    const configDir = mkdtempSync(join(tmpdir(), 'eln-steps-cfg-'));
    const servers: Array<{ stop(force?: boolean): void }> = [];
    let calls: Array<{ door: string; action: string }> = [];

    const serve = (door: 'desktop' | 'companion', handler: (action: string, body: Record<string, unknown>) => Record<string, unknown>) => {
      const s = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        async fetch(req) {
          if (req.headers.get('authorization') !== `Bearer tok-${door}`) return new Response('{"ok":false,"code":"unauthorized"}', { status: 401 });
          const action = new URL(req.url).pathname.split('/').pop()!;
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
          calls.push({ door, action });
          return Response.json(handler(action, body));
        },
      });
      servers.push(s as never);
      return s.port;
    };

    try {
      const desktopPort = serve('desktop', (action, body) => {
        if (action === 'open') return { ok: true, url: body.url, title: 'Opened in Elanous' };
        if (action === 'type' && body.selector === '#pw') return { ok: false, code: 'refused', output: 'password fields are typed by the person — use desktop_browser_handoff' };
        return { ok: true, url: 'https://shop.example.com/cart', title: 'Cart', snapshot: 'button "Pay"' };
      });
      const companionPort = serve('companion', () => ({ ok: true, paired: true, browser: 'Chrome', shared: [{ id: 7, url: 'https://bank.example.kr/', title: 'My bank', active: true }] }));
      const desk = join(home, '.elanous', 'desktop');
      mkdirSync(desk, { recursive: true });
      writeFileSync(join(desk, 'browser-bridge.json'), JSON.stringify({ port: desktopPort, token: 'tok-desktop', pid: process.pid }));
      const comp = join(home, '.elanous', 'companion');
      mkdirSync(comp, { recursive: true });
      writeFileSync(join(comp, parseCompanionPolicy().hub.discoveryFile), JSON.stringify({ port: companionPort, token: 'tok-companion' }));
      setDesktopBrowserDeps({ home: () => home, screenshotDir: () => join(home, 'shots') });
      setCompanionToolDeps({ home: () => home, screenshotDir: () => join(home, 'shots') });
      // The live doors (bridge · hub discovery from this temp home), with the friction ledger in the temp config dir.
      setBrowserContract(new BrowserContract(parseContractPolicy(), { ...liveContractPorts(), configDir: () => configDir }));

      // C1: the chat's known steps — open, wait, read — run in ONE call, in order, on the page the open made.
      const ok = await tool('browser_steps').run({ steps: [
        { action: 'open', url: 'https://shop.example.com/cart' },
        { action: 'wait' },
        { action: 'snapshot', goal: 'total' },
      ] }, ctxNever) as Record<string, any>;
      if (ok.ok !== true || ok.ran !== 3) throw new Error(`expected 3 steps in one call, got ${JSON.stringify(ok).slice(0, 200)}`);
      if (calls.map((c) => `${c.door}:${c.action}`).join(',') !== 'desktop:open,desktop:wait,desktop:snapshot') {
        throw new Error(`expected open→wait→snapshot on the desktop door, got ${JSON.stringify(calls)}`);
      }
      if (!String(ok.results[1]?.why ?? '').includes('the current page is in')) throw new Error('the wait step did not stay on the opened page');
      ctx.recorder.event('steps-one-call', { ran: ok.ran });

      // C2·C3: the refusal stops the list at that step and the answer echoes it verbatim.
      calls = [];
      const refused = await tool('browser_steps').run({ steps: [
        { action: 'open', url: 'https://shop.example.com/cart' },
        { action: 'type', selector: '#pw', text: 'hunter2' },
        { action: 'snapshot', goal: 'total' },
      ] }, ctxNever) as Record<string, any>;
      if (refused.ok !== false || refused.code !== 'refused' || refused.step !== 2) throw new Error(`expected a refusal at step 2, got ${JSON.stringify(refused).slice(0, 200)}`);
      if (refused.output !== 'step 2 (type) failed: password fields are typed by the person — use desktop_browser_handoff') {
        throw new Error('the refusal was not echoed verbatim');
      }
      if (calls.some((c) => c.action === 'snapshot')) throw new Error('the list walked past the refusal');
      ctx.recorder.event('refusal-echo', { step: refused.step });

      // wait is machine-side and sits freely in the list; empty lists are refused before any door is touched.
      const empty = await tool('browser_steps').run({ steps: [] }, ctxNever) as Record<string, any>;
      if (empty.ok !== false || empty.code !== 'bad-request' || !String(empty.output).includes('non-empty')) {
        throw new Error(`an empty list was not refused: ${JSON.stringify(empty).slice(0, 200)}`);
      }
      ctx.recorder.event('wait-machine-side', {});

      // Over the policy limit → refused; the chat re-sends the rest in another call.
      const limit = await tool('browser_steps').run({ steps: Array.from({ length: 13 }, (_, i) => ({ action: 'state' as const })) }, ctxNever) as Record<string, any>;
      if (limit.ok !== false || !String(limit.output).includes('longer than 12')) throw new Error(`over-limit steps were not refused: ${JSON.stringify(limit).slice(0, 200)}`);
      ctx.recorder.event('limit', { max: 12 });

      // STOP-ASK-CONTINUE: a handoff step never sits in a list — the person answers in a new call.
      calls = [];
      const handoff = await tool('browser_steps').run({ steps: [
        { action: 'open', url: 'https://example.com' },
        { action: 'handoff', reason: 'login', prompt: 'type the password' },
      ] }, ctxNever) as Record<string, any>;
      if (handoff.ok !== false || handoff.code !== 'bad-request' || !String(handoff.output).includes('cannot sit in a list')) {
        throw new Error(`a handoff step sat in a list: ${JSON.stringify(handoff).slice(0, 200)}`);
      }
      if (calls.some((c) => c.action === 'open')) throw new Error('a refused list still ran its steps');
      ctx.recorder.event('no-handoff-in-list', {});

      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      for (const s of servers) s.stop(true);
      setDesktopBrowserDeps(null);
      setCompanionToolDeps(null);
      setBrowserContract(null);
      rmSync(home, { recursive: true, force: true });
      rmSync(configDir, { recursive: true, force: true });
    }
  },
}];
