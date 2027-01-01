import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DECISIONS_PATH, handleDecisions } from '../../../nexus/api/decisions-route.js';
import { BROWSER_CONTRACT_RUNTIMES, liveContractPorts, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const extension = join(import.meta.dir, '../../../../apps/browser-extension');
const { createCompanion } = require(join(extension, 'core.js'));
const { POLICY } = require(join(extension, 'policy.js'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-EXT-ACCOUNT-4',
  title: 'Phone approval drives one operation on a signed-in shared tab',
  async run(ctx) {
    const home = ctx.universeRoot;
    const ledger = new DecisionLedger({ stateDir: home, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const hub = new CompanionHub({ home, port: 0, relayDecisions: ledger, log: () => {} });
    const origin = new URL('https://shared.example.test');
    const shared = { id: 7, url: origin.href, title: 'Signed-in workspace', groupId: 1, active: false };
    const privateTab = { ...shared, id: 8, groupId: -1, active: true };
    const secret = randomUUID();
    const frames: unknown[] = [];
    const driven: number[] = [];
    const detached: number[] = [];
    const actions: string[] = [];
    let held: { started: () => void; resume: Promise<void> } | undefined;
    let complete: ((id: number, info: { status: string }) => void) | undefined;
    const chrome = {
      storage: { local: { get: async () => ({}), set: async () => {} } },
      tabGroups: { query: async () => [{ id: 1 }] },
      tabs: {
        query: async ({ groupId }: { groupId?: number }) => [shared, privateTab].filter((tab) => groupId === undefined || tab.groupId === groupId),
        get: async (id: number) => id === shared.id ? shared : privateTab,
        ungroup: async () => { shared.groupId = -1; },
        group: async () => { shared.groupId = 1; },
        update: async (id: number, { url }: { url: string }) => {
          if (id !== shared.id) throw new Error('Navigation targeted an unshared tab.');
          shared.url = url;
          setTimeout(() => complete?.(id, { status: 'complete' }), 0);
        },
        onUpdated: {
          addListener: (listener: typeof complete) => { complete = listener; },
          removeListener: () => { complete = undefined; },
        },
      },
      debugger: {
        attach: async () => {},
        detach: async ({ tabId }: { tabId: number }) => { detached.push(tabId); },
        sendCommand: async ({ tabId }: { tabId: number }, method: string) => {
          actions.push(method);
          if (method === 'Accessibility.getFullAXTree') driven.push(tabId);
          if (held) { held.started(); await held.resume; }
          if (method === 'Accessibility.getFullAXTree') {
            return { nodes: [{ nodeId: String(tabId), role: { value: 'textbox' }, name: { value: 'Password' }, value: { value: secret } }] };
          }
          if (method === 'Page.getFrameTree') {
            return { frameTree: { frame: { id: 'main-frame', url: shared.url }, childFrames: [] } };
          }
          return {};
        },
      },
    };
    class Socket extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]);
        this.addEventListener('message', ({ data }) => {
          const frame = JSON.parse(String(data));
          if (frame.type === 'request') frames.push(frame);
        });
      }
      send(data: string) {
        const frame = JSON.parse(data);
        if (frame.type === 'result') frames.push(frame);
        super.send(data);
      }
    }
    const errors: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('relay-drive.check', { name, pass });
      if (!pass) errors.push(name);
    };
    let socket: Socket | undefined;
    try {
      const { port, code } = hub.start();
      const ext = createCompanion({
        chrome, policy: { ...POLICY, port },
        WebSocketImpl: class extends Socket {
          constructor(url: string) { super(url); socket = this; }
        },
      });
      await ext.connect(code);
      setCompanionToolDeps({ home: () => home });
      setBrowserContract(new BrowserContract(parseContractPolicy(), {
        ...liveContractPorts(), present: (body) => body === 'companion', configDir: () => home,
      }));
      const act = BROWSER_CONTRACT_RUNTIMES.find((tool) => tool.id === 'browser_act')!;
      const run = (args: Record<string, unknown> = {}) =>
        act.run({ action: 'snapshot', need: 'signed-in', ...args }, { surface: 'mcp' }) as Promise<Record<string, any>>;
      for (let retry = 0; retry < 100 && !((await hub.action('state', {})).shared as unknown[]).length; retry++) await Bun.sleep(10);
      const phone = (path: string, choice?: string, owner = true) => handleDecisions(new Request(new URL(path, origin), choice ? {
        method: 'POST', body: JSON.stringify({ choice }),
      } : undefined), { authorize: () => true, ownerProof: () => owner, ledger, signer: null });
      const ask = async (args?: Record<string, unknown>) => {
        const out = await run(args);
        check('signed-in operation waits on a card for the shared tab', out.code === 'consent-required' && out.body === 'companion' && out.tabId === shared.id);
        if (typeof out.confirmation?.cardId !== 'string') throw new Error('No phone approval card was returned.');
        return out.confirmation.cardId as string;
      };
      const answer = (id: string, choice: string) => phone(`${DECISIONS_PATH}/${id}/decide`, choice);
      check('active unshared tab is refused', (await run({ tabId: privateTab.id })).code === 'not-shared');
      const first = await ask();
      check('no CDP before consent', actions.length === 0);
      check('phone member cannot approve an owner browser step', (await phone(`${DECISIONS_PATH}/${first}/decide`, 'a', false)).status === 403);
      const cards = await (await phone(`${DECISIONS_PATH}?status=open`)).json() as { decisions: Array<{ id: string }> };
      check('phone can see and approve the card', cards.decisions.some((card) => card.id === first) && (await answer(first, 'a')).ok);
      check('approval cannot authorize a changed action', (await run({ action: 'click', selector: '#next', consentCardId: first })).code === 'consent-denied');
      const snapshot = await run({ consentCardId: first });
      check('approved snapshot drives only the shared tab', snapshot.ok === true && snapshot.snapshot === 'textbox "Password"' && driven.length === 1 && driven[0] === shared.id);
      check('approval cannot be reused', (await run({ consentCardId: first })).code === 'consent-denied');
      const navigation = { action: 'open', url: new URL('/next', origin).href };
      const openCard = await ask(navigation);
      check('navigation waits until the phone approves', shared.url === origin.href && (await answer(openCard, 'a')).ok);
      const opened = await run({ ...navigation, consentCardId: openCard });
      check('approved navigation changes only the shared tab', opened.ok === true && shared.url === navigation.url && privateTab.url === origin.href);
      const second = await ask();
      check('next operation asks again and phone can decline', second !== first && (await answer(second, 'b')).ok);
      check('decline stops that operation', (await run({ consentCardId: second })).code === 'consent-denied' && driven.length === 1);
      const third = await ask();
      check('phone approves a pending operation before Stop', (await answer(third, 'a')).ok);
      const fourth = await ask();
      check('phone approves the operation that will be interrupted', (await answer(fourth, 'a')).ok);
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      held = { started: started.resolve, resume: resume.promise };
      const inFlight = run({ consentCardId: fourth });
      await Promise.race([started.promise, inFlight.then(() => { throw new Error('The approved snapshot did not reach the browser.'); })]);
      await ext.stop();
      resume.resolve();
      check('Stop refuses an in-flight operation', (await inFlight).code === 'refused');
      check('Stop detaches and unshares', detached.includes(shared.id) && shared.groupId === -1);
      await ext.share(shared.id);
      check('Stop revokes approval even after resharing', (await run({ consentCardId: third })).code === 'consent-denied' && driven.length === 2);
      check('raw relay operation frames omit the browser field value', frames.length > 0 && !JSON.stringify(frames).includes(secret));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      socket?.close();
      hub.stop();
      setBrowserContract(null);
      setCompanionToolDeps(null);
    }
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];
