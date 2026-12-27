// CHAT-SHOWS-NO-INSTALL-CARD (CEO 12-26: an English «Install risky operations changes» card covered the chat, and what was decided
// kept coming back) — the chat draws none of the headquarters' cards; they stand behind the «Headquarters» entry.
// Real: the whole chat, the phone menu with its entry, the headquarters page, the decision ledger, the decisions and
// graph-approval doors and their token check. Fake: the cards, the waiting runs, the runner that takes an answered run on,
// the network (calls go straight to the doors).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { inFederation } from '../../../kit/elan-organ/blocked-route.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { checkAuth, ownerCredentialAuth } from '../../../nexus/api/meta-auth.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
// Loaded by path, as the other scenes do: the root type check must not reach into the web app's pages.
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/components/${file}`, import.meta.url)));
const { DaemonContext } = page('providers/DaemonProvider.tsx');
const { ChatLayout } = page('chat/ChatLayout.tsx');
const { HeadquartersPage } = page('hq/HeadquartersPage.tsx');
const { MobileBottomTabs } = page('shell/MobileBottomTabs.tsx');

interface Node { type: unknown; props: Record<string, any>; children: Array<Node | string>; findAll(test: (node: Node) => boolean): Node[] }
interface Tree { root: Node; toJSON(): unknown; unmount(): void }

const OWNER = 'owner-token-of-this-pc';
// The waiting run every PC holds is data, kept beside the scene.
const RUN = JSON.parse(readFileSync(new URL('./CHAT-SHOWS-NO-INSTALL-CARD.run.json', import.meta.url), 'utf8')) as { graphId: string; pending: object };
const text = (node: Node | string): string => typeof node === 'string' ? node : node.children.map(text).join('');

/** One PC: its ledger and waiting runs, reached through the real doors with the owner's token. */
function pc(root: string, orgFile: string, ownerCards: number, waiting: ReadonlyArray<[string, number]>) {
  const ledger = new DecisionLedger({ stateDir: join(root, 'state'), postDecisionNotice: () => 0, pointToBus: () => undefined });
  const raise = (title: string, refs?: string[]) => ledger.raise({
    title, category: refs ? 'scope' : 'other', scqa: { s: `${title} — 상황`, c: '결정이 필요합니다' },
    options: [{ key: 'a', label: '진행', consequence: '지금 진행합니다' }, { key: 'b', label: '대기', consequence: '내일 다시 봅니다' }],
    recommendation: { option: 'a', why: '권고' }, raisedBy: { agent: 'OP' }, ...(refs ? { refs } : {}),
  });
  const owner = Array.from({ length: ownerCards }, (_, i) => raise(`대표 안건 ${i + 1}`));
  const council = raise('Install risky operations changes 0123456789ab', ['tier:delegated']);
  const runs = join(root, 'graph-runs', RUN.graphId);
  mkdirSync(runs, { recursive: true });
  for (const [runId, hours] of waiting) writeFileSync(join(runs, `${runId}.json`), JSON.stringify({
    ...RUN, runId,
    pending: { ...RUN.pending, message: `게시 승인 ${runId}`, since: new Date(Date.now() - hours * 3_600_000).toISOString() },
  }));
  const authorize = (request: Request) => checkAuth(request, { bearerToken: OWNER });
  const answered: string[] = [];
  const decide: NonNullable<Parameters<typeof handleGraphApprovals>[1]>['decide'] = (graphId, runId, decision) => {
    answered.push(`${graphId}/${runId} ${decision}`);
    const done = { graphId, runId, status: 'done', path: [], nodes: [] };
    writeFileSync(join(runs, `${runId}.json`), JSON.stringify(done));
    return done as never;
  };
  const client = { fetchResponse: async (path: string, init?: RequestInit) => {
    const request = new Request(new URL(path, 'http://pc.invalid'), { ...init, headers: { ...init?.headers, authorization: `Bearer ${OWNER}` } });
    return path.startsWith('/v1/graph-approvals')
      ? handleGraphApprovals(request, { authorize, authReason: () => 'bearer-match', decide, root, configDir: root })
      : handleDecisions(request, { ledger, authorize, ownerProof: ownerCredentialAuth, federation: inFederation(join(root, orgFile)), signer: null });
  }, fetchJson: async () => ({ messages: [] }), sessionStoreEventsUrl: () => '', voiceWsUrl: () => '', voiceCost: async () => ({}),
    connectAcp: () => { throw new Error('no ACP in this scene'); },
    subscribeChatEvents: () => () => undefined, subscribeChatFeedbackEvents: () => () => undefined };
  return { ledger, owner, council, client, answered };
}

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); };

/** The page opened anew: the chat's history, the menu and the headquarters page, as this PC's daemon answers them. */
async function open(client: object) {
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId: () => undefined, setConfig: () => undefined };
  const trees: Tree[] = [];
  await act(async () => {
    for (const child of [createElement(ChatLayout), createElement(MobileBottomTabs), createElement(HeadquartersPage)]) {
      trees.push(create(createElement(DaemonContext.Provider, { value: daemon }, child)));
    }
  });
  await settle();
  const [chat, menu, page] = trees as [Tree, Tree, Tree];
  const found = (tree: Tree, attribute: string) => tree.root.findAll((node) => typeof node.type === 'string' && node.props[attribute] !== undefined);
  return {
    chatCards: () => found(chat, 'data-decision-card').length,
    chatWords: () => text(chat.root),
    chatApprovals: () => chat.root.findAll((node) => node.type === 'button' && node.props['aria-controls'] === 'chat-approvals-panel').map(text),
    pressChat: async (words: string) => { await act(async () => { chat.root.findAll((node) => node.type === 'button' && text(node) === words)[0]!.props.onClick(); }); await settle(); },
    entry: () => found(menu, 'data-elanous-hq-entry').map((node) => ({ name: node.props['aria-label'] as string })),
    cards: () => found(page, 'data-decision-card').map((node) => node.props['data-decision-card'] as string),
    past: () => found(page, 'data-decided-card').map((node) => ({ id: node.props['data-decided-card'] as string, words: text(node) })),
    words: () => text(page.root),
    press: async (test: (node: Node) => boolean) => { await act(async () => { page.root.findAll((node) => node.type === 'button' && test(node))[0]!.props.onClick(); }); await settle(); },
    close: async () => { await act(async () => { for (const tree of trees) tree.unmount(); }); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SHOWS-NO-INSTALL-CARD',
  title: 'The headquarters cards stand behind their own menu entry, never over the chat, and a decided one stays decided',
  async run(ctx) {
    const keys = ['window', 'document', 'navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    put('IS_REACT_ACT_ENVIRONMENT', true);
    put('localStorage', localStorage);
    put('navigator', { language: 'ko-KR', userAgent: 'Mozilla/5.0 (iPad)', platform: 'iPad' });
    put('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, innerWidth: 1133, history: { state: null, replaceState: () => undefined }, location: { search: '', href: 'http://pc.invalid/app/chat', origin: 'http://pc.invalid' }, confirm: () => true, setTimeout, clearTimeout, setInterval, clearInterval }));
    put('document', Object.assign(new EventTarget(), { hidden: false, querySelector: () => null }));
    try {
      // ── the headquarters owner: 40 open decisions, 1 card for the install council, 2 waiting approvals
      // Two approvals still waiting, and three left behind more than a day ago (dead runs of a train).
      const hq = pc(join(ctx.universeRoot, 'hq'), 'federation.yaml', 40, [['publish-1', 1], ['publish-2', 23], ['dead-1', 25], ['dead-2', 72], ['dead-3', 400]]);
      let screen = await open(hq.client);
      assert.equal(screen.chatCards(), 0, 'a decision card stands over the chat');
      assert.deepEqual(screen.chatApprovals(), [], 'the headquarters chat carries an approval chip');
      assert.ok(screen.chatWords().includes('무엇을 해 볼까요?'), `the start screen: ${screen.chatWords()}`);
      assert.deepEqual(screen.entry(), [{ name: '본부 42' }]);
      assert.deepEqual(screen.cards().sort(), hq.owner.map((card) => card.id).sort());
      assert.ok(!screen.cards().includes(hq.council.id), 'the council\'s install card is among the owner\'s decisions');
      assert.ok(!screen.words().includes('Install risky'), screen.words());
      for (const word of ['대표 결정', '승인 대기', '지난 결정', '추천', '지금 진행합니다']) assert.ok(screen.words().includes(word), `the page lacks «${word}»`);
      for (const word of ['게시 승인 publish-1', '게시 승인 publish-2']) assert.ok(screen.words().includes(word), `the page lacks «${word}»`);
      assert.ok(!screen.words().includes('게시 승인 dead-'), 'an approval older than a day is listed');
      ctx.recorder.event('hq.open', { entry: screen.entry()[0]!.name, cards: screen.cards().length, chatCards: screen.chatCards() });

      // one press decides: it leaves at once and stands first among the past ones
      const first = screen.cards()[0]!;
      await screen.press((node) => text(node).startsWith('대기'));
      assert.ok(!screen.cards().includes(first), 'the decided card still waits');
      assert.equal(screen.cards().length, 39);
      assert.deepEqual(screen.entry(), [{ name: '본부 41' }]);
      assert.equal(hq.ledger.show(first).status, 'decided');
      await screen.press((node) => node.props['data-elanous-hq-part'] === 'past');
      assert.deepEqual(screen.past().map((row) => row.id), [first]);
      assert.ok(screen.past()[0]!.words.includes('대기') && screen.past()[0]!.words.includes('직접 정함'), screen.past()[0]!.words);
      await screen.close();

      // opened anew (a new connection, nothing remembered by the page): it does not come back
      screen = await open({ ...hq.client });
      assert.ok(!screen.cards().includes(first), 'the decided card came back after a reload');
      assert.equal(screen.cards().length, 39);
      assert.deepEqual(screen.entry(), [{ name: '본부 41' }]);
      assert.equal(screen.chatCards(), 0);
      ctx.recorder.event('hq.reload', { cards: screen.cards().length, entry: screen.entry()[0]!.name });
      await screen.close();

      // ── a customer's own PC (no federation), with cards of its own and one waiting approval: no «본부» entry, no decision
      //    card over the chat, and the approval is still seen and answered in the chat
      const home = pc(join(ctx.universeRoot, 'customer'), 'workspace.yaml', 2, [['feed-preview', 1]]);
      screen = await open(home.client);
      assert.deepEqual(screen.entry(), []);
      assert.deepEqual(screen.cards(), []);
      assert.equal(screen.chatCards(), 0);
      assert.ok(screen.words().includes('본부를 운영하는 사람만 들어올 수 있어요.'), screen.words());
      assert.equal((await home.client.fetchResponse('/v1/decisions?status=decided')).status, 403);
      assert.deepEqual(screen.chatApprovals(), ['승인 대기 1'], 'the customer lost the view of the waiting approval');
      await screen.pressChat('승인 대기 1');
      assert.ok(screen.chatWords().includes('게시 승인 feed-preview'), screen.chatWords());
      await screen.pressChat('승인');
      assert.deepEqual(home.answered, ['fixture/feed-preview approved']);
      assert.deepEqual(screen.chatApprovals(), []);
      ctx.recorder.event('hq.customer', { entry: screen.entry().length, answered: home.answered.length });
      await screen.close();
      return { ok: true };
    } finally {
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
