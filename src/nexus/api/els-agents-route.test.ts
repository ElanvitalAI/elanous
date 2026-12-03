// DESKTOP-AGENTS-ROUTE: the Nexus Agents doors over the synthetic desktop world (SIM-DESKTOP-WORLD) — host-a local · host-b up ·
// host-c down, SEAT-A1 asking. GET answers slice 1's model for the same federated answer; a stop runs the real ElsControl door
// (createControl · control-audit.jsonl in a temp state dir) against a fake els ctl.sock, and leaves exactly one receipt line.
// Expectations are typed out, except «same model» which must equal agentsListView's own answer by construction.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentsListView, type AgentsListView } from '../../els/agents-list-view.js';
import { audit } from '../../els/control.js';
import { runElsControl } from '../../els/els-control-tool.js';
import { elsHostName } from '../../els/server.js';
import { SimDesktopFixture } from '../../../test/fixtures/sim-desktop-fixture.js';
import { createElsAgentsRoute, type ElsAgentsRouteDeps } from './els-agents-route.js';

// The els journal (`els ls` on ctl.sock) of the world's local host: workspace wa holds tabs ta1/ta2 with panes pa1/pa2.
const JOURNAL = {
  workspaces: [{ id: 'wa', name: 'alpha' }],
  tabs: [{ id: 'ta1', workspaceId: 'wa' }, { id: 'ta2', workspaceId: 'wa' }],
  panes: [{ pane: 'pa1', tab: 'ta1', kind: 'eln' }, { pane: 'pa2', tab: 'ta2', kind: 'claude' }],
};

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))); });

/** A fake els tool socket: answers the journal lookup and records every other request; an interrupt stops the pane in the world. */
async function fakeEls(dir: string, world: SimDesktopFixture): Promise<Record<string, unknown>[]> {
  const received: Record<string, unknown>[] = [];
  const server = createServer((socket: Socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        const request = JSON.parse(line) as Record<string, unknown>;
        if (request.op === 'auth') { socket.write(`${JSON.stringify({ exitCode: 0, message: 'auth: fixture' })}\n`); continue; }
        if (request.op === 'ls') { socket.write(`${JSON.stringify({ exitCode: 0, message: JSON.stringify(JOURNAL) })}\n`); continue; }
        received.push(request);
        if (request.op === 'interrupt') world.stop(String(request.pane), 'quit');
        socket.write(`${JSON.stringify({ exitCode: 0, message: `interrupted ${String(request.pane)}` })}\n`);
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(dir, 'ctl.sock'), () => resolve()); });
  return received;
}

function setup() {
  const world = new SimDesktopFixture();
  const dir = mkdtempSync(join(tmpdir(), 'agents-route-'));
  const deps: ElsAgentsRouteDeps = {
    list: async () => ({ exitCode: 0, message: world.federatedList() }),
    stop: (pane) => runElsControl({ action: 'stop', pane }, { socketPath: join(dir, 'els.sock'), stateDir: dir }),
    refuse: (entry) => audit(dir, entry),
  };
  const auditLines = (): Record<string, unknown>[] => {
    const file = join(dir, 'control-audit.jsonl');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];
  };
  return { world, dir, deps, auditLines };
}

// DESKTOP-HAND-TAB: the ledger-backed source swap — the hand column replaces the els read, the fallback
// preserves a shells-only host's today behaviour, and a thrown read never blanks the tab.
test('DESKTOP-HAND-TAB: the Agents tab reads the hand ledger column when it carries hand events (source observed, same screen)', async () => {
  const { world } = setup();
  world.handTurn({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', deltas: 2 });
  world.handRequest({ hand: 'HAND-17', sessionId: 's-run-1', turnId: 't1', requestId: 'req-1' });
  const reads: number[] = [];
  const answer = await createElsAgentsRoute({
    ...setup().deps,
    list: async () => { throw new Error('els must not be read when the hand column is the source'); },
    handEvents: () => { reads.push(1); return world.handEvents; },
  }).list();
  expect(reads.length).toBeGreaterThanOrEqual(1); // 근거: #42047 — the read source is the hand ledger events, observed
  expect(answer.status).toBe(200);
  const view = answer.body as AgentsListView;
  expect(view.hosts).toEqual([{ name: elsHostName(), reach: 'local', badge: '' }]);
  expect(view.agents.map((row) => [row.pane, row.host, `${row.activity}${row.attention}`, row.asking])).toEqual([['s-run-1', elsHostName(), '🟢✋', true]]);
});

test('DESKTOP-HAND-TAB: a host whose ledger has no hand events keeps the els path (fallback, shells-only behaviour preserved)', async () => {
  const { world, deps } = setup();
  world.approval('approval-1', 'echo safe');
  const answer = await createElsAgentsRoute({ ...deps, handEvents: () => [] }).list();
  expect(answer.status).toBe(200);
  expect(answer.body).toEqual(agentsListView(world.federatedList()));
});

test('DESKTOP-HAND-TAB: a thrown hand-ledger read falls through to the els path — the tab never blanks', async () => {
  const { world, deps } = setup();
  world.approval('approval-1', 'echo safe');
  const answer = await createElsAgentsRoute({ ...deps, handEvents: () => { throw new Error('ledger unreadable'); } }).list();
  expect(answer.status).toBe(200);
  expect(answer.body).toEqual(agentsListView(world.federatedList()));
});

const brief = (view: AgentsListView) => view.agents.map((row) => [row.pane, row.host, row.reach, `${row.activity}${row.attention}`, row.exited, row.actions.map((a) => a.kind)]);

test('GET answers slice 1\'s model for the federated answer: local · up · down ✕ hosts, ✋ on the asking row, ✉2 on the unread one', async () => {
  const { world, deps } = setup();
  world.approval('approval-1', 'echo safe');
  const answer = await createElsAgentsRoute(deps).list();
  expect(answer.status).toBe(200);
  expect(answer.body).toEqual(agentsListView(world.federatedList()));
  const view = answer.body as AgentsListView;
  expect(view.hosts).toEqual([
    { name: 'host-a', reach: 'local', badge: '' },
    { name: 'host-b', reach: 'up', badge: '' },
    { name: 'host-c', reach: 'down', badge: '✕' },
  ]);
  expect(brief(view)).toEqual([
    ['pa1', 'host-a', 'local', '⚪✋', false, ['stop', 'approve', 'reject']],
    ['pa2', 'host-a', 'local', '🟢✉2', false, ['stop']],
    ['host-b:wb/tb1/pb1', 'host-b', 'up', '🟢', false, ['stop']],
  ]);
});

test('GET reports an unavailable els as 503, never an empty «all clear» list', async () => {
  const { deps } = setup();
  const answer = await createElsAgentsRoute({ ...deps, list: async () => ({ exitCode: 1, message: 'els: no els server is running' }) }).list();
  expect(answer).toEqual({ status: 503, body: { error: 'els-unavailable', reason: 'els: no els server is running' } });
});

test('stop runs the ElsControl door once: one interrupt to the pane, one receipt line in control-audit.jsonl, the row reads exited', async () => {
  const { world, dir, deps, auditLines } = setup();
  const received = await fakeEls(dir, world);
  const route = createElsAgentsRoute(deps);
  const answer = await route.stop({ pane: 'pa1', mode: 'quit' });
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({ tool: 'ElsControl', action: 'stop', allowed: true, ok: true, pane: 'pa1', mode: 'quit', request: { op: 'interrupt', pane: 'pa1' } });
  expect(received).toEqual([{ op: 'interrupt', pane: 'pa1' }]);
  expect(world.readEvents()).toEqual([{ type: 'pane.stopped', id: 'pa1', mode: 'quit' }]);
  const lines = auditLines();
  // The door writes its intent line before it runs and one result line after: the receipt is the result line.
  expect(lines.map((line) => [line.principal, line.pane, line.action, line.result])).toEqual([
    ['eln:tool', 'pa1', 'do', 'executing'],
    ['eln:tool', 'pa1', 'do', 'executed'],
  ]);
  expect(lines.filter((line) => line.result !== 'executing')).toHaveLength(1);
  const after = (await route.list()).body as AgentsListView;
  expect(brief(after)[0]).toEqual(['pa1', 'host-a', 'local', '✅', true, []]);
});

test('stop without mode, with a mode the row does not offer, on a remote row or an unknown pane: refused before the door, one denied line each', async () => {
  const { world, dir, deps, auditLines } = setup();
  const received = await fakeEls(dir, world);
  const route = createElsAgentsRoute(deps);
  expect(await route.stop({ pane: 'pa1' })).toMatchObject({ status: 400, body: { ok: false, code: 'mode-required' } });
  expect(await route.stop({ pane: 'pa1', mode: 'force' })).toMatchObject({ status: 400, body: { ok: false, code: 'mode-not-offered' } });
  expect(await route.stop({ pane: 'host-b:wb/tb1/pb1', mode: 'quit' })).toMatchObject({ status: 409, body: { ok: false, code: 'remote-stop' } });
  expect(await route.stop({ pane: 'nope', mode: 'quit' })).toMatchObject({ status: 404, body: { ok: false, code: 'no-stop' } });
  expect(await route.stop({ mode: 'quit' })).toMatchObject({ status: 400, body: { ok: false, code: 'target-required' } });
  expect(received).toEqual([]);
  expect(world.readEvents()).toEqual([]);
  expect(auditLines().map((line) => [line.pane, line.action, line.result, String(line.reason).split(':')[0]])).toEqual([
    ['pa1', 'stop', 'denied', 'mode-required'],
    ['pa1', 'stop', 'denied', 'mode-not-offered'],
    ['host-b:wb/tb1/pb1', 'stop', 'denied', 'remote-stop'],
    ['nope', 'stop', 'denied', 'no-stop'],
    ['', 'stop', 'denied', 'target-required'],
  ]);
});

test('stop by seat finds the same row as by pane', async () => {
  const { world, dir, deps } = setup();
  const received = await fakeEls(dir, world);
  const answer = await createElsAgentsRoute(deps).stop({ seat: 'SEAT-A2', mode: 'quit' });
  expect(answer.status).toBe(200);
  expect(received).toEqual([{ op: 'interrupt', pane: 'pa2' }]);
});
