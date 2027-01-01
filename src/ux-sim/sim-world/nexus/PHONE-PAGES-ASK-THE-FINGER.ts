// The real clients of the pages against the real doors of agents, rooms, decisions, runs and workflows, over HTTP with a phone's key. Made up: the app around the page
// (its bridge and the secure chip) and the list of agents.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerAgent } from '../../../../apps/pwa/src/components/agents/agents-api.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { decide } from '../../../../apps/pwa/src/lib/decisions-api.js';
import { fingerNeeded, yesIsHere } from '../../../../apps/pwa/src/lib/finger-needed.js';
import { createGraphApprovalsApi, graphApprovalErrorText } from '../../../../apps/pwa/src/lib/graph-approvals-api.js';
import { roomsApi } from '../../../../apps/pwa/src/lib/rooms-client.js';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client.js';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { FileApprovalCardStore } from '../../../hitl/store.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { createElsAgentsRoute, ELS_AGENTS_ANSWER_PATH } from '../../../nexus/api/els-agents-route.js';
import { fingerGap } from '../../../nexus/api/finger-of-request.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { registerApproval } from '../../../nexus/api/workflow-approvals.js';
import { handleWorkflowApprovalApprove } from '../../../nexus/api/workflows.js';
import { roomsDecisions } from '../../../rooms/room-decisions.js';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { phoneApp } from './PHONE-CHAT-ASKS-THE-FINGER.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-PAGES-ASK-THE-FINGER',
  title: 'On every page of the phone app a yes to what cannot be undone asks for the finger once and then counts; stopping it leaves the question as it was',
  async run(ctx) {
    const root = ctx.universeRoot; const dir = getElanousConfigDirOverride(); setElanousConfigDir(root);
    const app = phoneApp(), finger = fingerPhone(), key = claimPhoneInvite(makePhoneInvite({ dir: root }).code, 'iPhone', { dir: root, finger: finger.given.key })!.key;
    const ledger = new DecisionLedger({ stateDir: root, resolveVersion: () => ({ released: null, dev: null, codename: null }) as never, postDecisionNotice: () => 0 });
    const card = () => ledger.raise({ title: '이번 달 요금', category: 'money', scqa: { s: '상황', c: '문제' }, options: [{ key: 'a', label: '결제', consequence: '돈이 나간다' }, { key: 'b', label: '보류', consequence: '안 한다', refuses: true }],
      recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: 'scene' }, crossCheckSkipped: 'scene' }).id;
    const graphId = 'scene-graph', nodeId = 'ask', runs = join(root, 'graph-runs', graphId); mkdirSync(runs, { recursive: true }); let decided = 0;
    writeFileSync(join(runs, 'r1.json'), JSON.stringify({ graphId, runId: 'r1', status: 'awaiting-approval', path: [nodeId], executed: 0, nodes: [], input: {}, pending: { nodeId, message: '오래된 파일을 모두 삭제할까요?', since: '2026-12-29T00:00:00Z' } }));
    const policy = readRoomsPolicy(), rooms = createRoomLedger({ dir: join(root, 'rooms'), policy }), me = { kind: 'human' as const, address: 'human:me' as const, name: 'Me', spaces: ['org:acme'] };
    const room = rooms.createRoom(me as never, { space: 'org:acme', title: 'Room' } as never); assert.ok(room.ok); rooms.invite(me as never, room.value.id, 'seat:TC');
    const fee = card(), line = rooms.post({ kind: 'agent', address: 'seat:TC' } as never, room.value.id, { body: '색을 고를까요?', card: { options: [{ key: 'a', label: '결제' }, { key: 'b', label: '보류' }], decisionRef: fee } } as never); assert.ok(line.ok);
    const roomDoor = createRoomsApi({ ledger: rooms, policy, authenticate: () => ({ principal: me as never, operator: true }), decisions: roomsDecisions(ledger) } as never);
    const cards = new FileApprovalCardStore(join(root, 'cards')), asks = cards.open({ title: 'rm -rf old-films', kind: 'bash', ttlMs: 60_000, pane: 'pa1' }).approvalId;
    const pane = { address: 'here:wa/ta1/pa1', workspace: 'alpha', tab: 'ta1', pane: 'pa1', title: 'one', cwd: '/sim', command: 'claude', state: 'idle', activityState: 'idle', unreadMail: null, kind: 'claude', host: 'here', reach: 'local', status: { state: 'WAITING_APPROVAL', since: 1, source: 'reported' } };
    const agents = createElsAgentsRoute({ list: async () => ({ exitCode: 0, message: JSON.stringify({ hosts: [{ name: 'here', reach: 'local' }], workspaces: [{ id: 'wa', name: 'alpha' }], remoteWorkspaces: [], tabs: [{ id: 'ta1', label: 'one' }], panes: [pane] }) }), stop: async () => { throw new Error('nobody stops here'); }, refuse: () => undefined, cards });
    const flow = registerApproval('flow-1', '거래처에 메일을 보낼까요?'); let seen = 0;
    const computer = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async (req) => {
      const { pathname: path } = new URL(req.url); seen += 1;
      if (path.startsWith('/v1/decisions/')) return (await handleDecisions(req, { ledger, authorize: () => true }))!;
      if (path.startsWith('/v1/graph-approvals/')) return handleGraphApprovals(req, { root, authorize: () => true, authReason: () => 'temp-token', decide: (() => { decided += 1; }) as never });
      if (path.startsWith('/v1/rooms/')) return (await roomDoor.handle(req))!;
      if (path.startsWith('/v1/workflows/')) return handleWorkflowApprovalApprove(req, 'flow-1', { noAuth: true } as never);
      assert.equal(path, ELS_AGENTS_ANSWER_PATH); const body: unknown = await req.json(), said = await agents.answer(body, 'phone', (q) => fingerGap(req, body, q).gap); return Response.json(said.body, { status: said.status });
    } });
    try {
      const base = `http://127.0.0.1:${computer.port}`, client = new DaemonClient({ baseUrl: base, token: key, provider: '' } as never), pay = card();
      assert.equal(yesIsHere(), true);
      const pages: { name: string; words: string; press(): Promise<unknown> }[] = [
        { name: 'agents', words: 'rm -rf old-films', press: () => answerAgent(client, { pane: 'pa1', approvalId: asks, decision: 'approve' }) },
        { name: 'rooms', words: '돈이 나간다', press: () => roomsApi.answerCard(client, room.value.id, line.value.message.id, 'a') },
        { name: 'decisions', words: '돈이 나간다', press: () => decide(client, pay, 'a') },
        { name: 'runs', words: '모두 삭제', press: () => createGraphApprovalsApi({ client }).decide(graphId, 'r1', 'approved') },
        { name: 'workflows', words: '메일을 보낼까요', press: () => createNexusClient({ baseUrl: base, token: key }).approveRun('flow-1') },
      ];
      /** One press: the app is asked once and gives `answer`. */
      const press = async (page: typeof pages[number], answer: (ask: typeof app.asked[number]) => string | null) => {
        let early: unknown; const before = app.asked.length, done = page.press().then(() => null, (cause: unknown) => (early = cause) as Error);
        for (let n = 0; n < 300 && app.asked.length === before; n += 1) await Bun.sleep(10);
        const ask = app.asked[before]; assert.ok(ask, `${page.name}: the app is asked for the finger (${String(early)})`); assert.ok(String(ask.text).includes(page.words), page.name);
        await app.answers(ask, answer(ask)); const cause = await done; assert.equal(app.asked.length, before + 1, `${page.name}: one press, one finger`); return cause;
      };
      for (const page of pages) {
        const stopped = await press(page, () => null); assert.ok(stopped, `${page.name}: a stopped yes counted`);
        assert.ok(page.name === 'decisions' ? stopped.message === 'decision cancelled' : fingerNeeded(stopped), `${page.name}: ${stopped.message}`); if (page.name === 'runs') assert.equal(graphApprovalErrorText(stopped), '');
        const wrong = await press(page, () => 'AAAA'); assert.ok(wrong, `${page.name}: any signature counted`); if (page.name === 'runs') assert.ok(graphApprovalErrorText(wrong).includes('한 번 더'));
        assert.equal(await press(page, (ask) => finger.yes(ask as never).signature), null, `${page.name}: the signed yes`);
      }
      await flow; assert.deepEqual([cards.answerOf(asks)?.approved, ledger.show(fee).choice, ledger.show(pay).choice, decided], [true, 'a', 'a', 1]);
      // A no asks for nothing. An app that cannot sign is not called, and the answer goes out once.
      const other = card(), asked = app.asked.length; await decide(client, other, 'b'); assert.equal(ledger.show(other).choice, 'b');
      app.marks.delete('data-phone-finger'); assert.equal(yesIsHere(), false); const last = card(), before = seen; await assert.rejects(decide(client, last, 'a')); assert.equal(seen, before + 1); assert.equal(app.asked.length, asked);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'PHONE-PAGES-ASK-THE-FINGER'); }
    finally { app.end(); await computer.stop(true); if (dir === undefined) resetElanousConfigDir(); else setElanousConfigDir(dir); }
  },
}];
