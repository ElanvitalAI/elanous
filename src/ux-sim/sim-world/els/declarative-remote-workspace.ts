import assert from 'node:assert/strict';
import { createFederation, tailnetWindowRoute } from '../../../els/federation.js';
import type { FederatedHost } from '../../../els/hosts.js';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';
import { workspaceUp } from '../../../els/workspace-up.js';
import type { ElsResult } from '../../../els/core.js';
import type { SimWorldScenario } from '../types.js';

export const FEDERATION_YAML = `version: 1
root: /tmp/fed-remote-test
hosts:
  remote-alpha: { ssh: remote-alpha }
  remote-beta: { ssh: remote-beta }
seats:
  OP:
    runtime: eln
    provider: openai-codex
    model: sim-lead-model
    title: HQ-Lead
  H1:
    host: remote-alpha
    remote: { allowed: true }
    runtime: eln
    provider: openai-codex
    model: sim-worker-model
    title: Worker-Alpha
  H2:
    host: remote-beta
    remote: { allowed: true }
    runtime: codex
    model: sim-codex-model
    profile: fast
    title: Worker-Beta
spaces:
  HQ:
    coordinator: OP
    seats: [H1, H2]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'E-DECLARATIVE-REMOTE-WORKSPACE',
  title: 'Apply declared local and remote seats, then converge without reopening them',
  async run(ctx) {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/fed-remote-test/.elanous/federation.yaml');
    assert.deepEqual(parsed.errors, []);
    const cfg = parsed.config!;

    const hosts: FederatedHost[] = [
      { name: 'remote-alpha', baseUrl: 'http://remote-alpha.example.test', route: 'ssh' },
      { name: 'remote-beta', baseUrl: 'http://remote-beta.example.test', route: 'ssh' },
    ];
    const remoteRequests: Array<{ host: string; path: string; payload: Record<string, unknown> }> = [];
    const localOpens: Array<{ id: string; space: string; command?: readonly string[]; title?: string }> = [];

    const state = {
      workspaces: [] as { id: string; name: string; coordinatorSeat?: string }[],
      tabs: [] as { id: string; workspaceId: string; label: string }[],
      panes: [] as { tab: string; pane: string; title: string; seat: string | null; state?: string; ptyId?: string }[],
    };

    const remotePanes = new Map<string, { ws: string; tab: string; pane: string; title: string; seat: unknown; state: string }[]>();
    let unreachable: string | undefined;
    const fed = createFederation({
      localHost: 'sim-local',
      askLocal: async () => ({ exitCode: 0, message: JSON.stringify(state) }),
      registry: { hosts, rejected: [] },
      fetchJson: async (host) => host.name === unreachable
        ? { status: 503, body: {} }
        : { status: 200, body: { host: host.name, panes: remotePanes.get(host.name) ?? [] } },
      routes: {
        ssh: tailnetWindowRoute(async (host, path, payload) => {
          const body = payload as Record<string, unknown>;
          remoteRequests.push({ host: host.name, path, payload: body });
          const ws = String(body.ws ?? 'HQ');
          const title = String(body.title ?? 'remote-pane');
          const seatId = body.uniqueSeat;
          remotePanes.set(host.name, [{ ws, tab: 't1', pane: 'p1', title, seat: seatId, state: 'running' }]);
          ctx.recorder.event('els.remote-workspace.open', { host: host.name, seat: seatId });
          return { status: 200, body: { pane: 'p1', address: `${ws}/t1/p1`, existing: false } };
        }),
      },
    });

    const printed: string[] = [];
    const deps = {
      listRemote: () => fed.list(),
      print: (s: string) => { printed.push(s); },
      confirm: async (): Promise<'approve'> => 'approve',
      request: async (r: { op: string; ws?: string; seat?: string }): Promise<ElsResult> => {
        if (r.op === 'ls') return { exitCode: 0, message: JSON.stringify(state) };
        if (r.op === 'coordinator') {
          const ws = state.workspaces.find((w) => w.id === r.ws);
          if (ws && r.seat) ws.coordinatorSeat = r.seat;
          return { exitCode: 0, message: `coordinator ${ws?.name}=${r.seat}` };
        }
        return { exitCode: 1, message: `unexpected op ${r.op}` };
      },
      open: async (id: string, space: string, launch?: { command: readonly string[]; title: string }): Promise<ElsResult> => {
        localOpens.push({ id, space, command: launch?.command, title: launch?.title });
        let ws = state.workspaces.find((w) => w.name === space);
        if (!ws) { ws = { id: `ws-${space}`, name: space }; state.workspaces.push(ws); }
        state.tabs.push({ id: `tab-${id}`, workspaceId: ws.id, label: launch?.title ?? id });
        state.panes.push({ tab: `tab-${id}`, pane: `pane-${id}`, title: launch?.title ?? id, seat: id, state: 'running', ptyId: `pty-${id}` });
        return { exitCode: 0, message: JSON.stringify({ pane: `pane-${id}`, existing: false }) };
      },
      openRemote: async (
        host: string,
        space: string,
        seat: { id: string; cwd: string },
        launch: { command: readonly string[]; title: string },
      ): Promise<ElsResult> => {
        const target = fed.newTarget(`${host}/${space}`);
        if (!target) return { exitCode: 1, message: `els new: host ${host} is not registered in els/hosts.json` };
        return fed.new(target, { ws: space, cwd: seat.cwd, command: launch.command, title: launch.title, uniqueSeat: seat.id }, 'els-up');
      },
    };

    const first = await workspaceUp(cfg, deps);
    assert.deepEqual(first, { exitCode: 0, message: 'els up: done' });

    // Local seat opened with custom title, provider and model.
    assert.deepEqual(localOpens, [
      {
        id: 'OP',
        space: 'HQ',
        title: 'HQ-Lead',
        command: ['eln', '--provider', 'openai-codex', '--model', 'sim-lead-model'],
      },
    ]);

    // Both remote hosts received /els/new via ELS-REMOTE-FEDERATION with exact command and title.
    assert.deepEqual(remoteRequests.map((r) => ({ host: r.host, path: r.path, ws: r.payload.ws, seat: r.payload.uniqueSeat, title: r.payload.title, command: r.payload.command })), [
      {
        host: 'remote-alpha',
        path: '/els/new',
        ws: 'HQ',
        seat: 'H1',
        title: 'Worker-Alpha',
        command: ['eln', '--provider', 'openai-codex', '--model', 'sim-worker-model'],
      },
      {
        host: 'remote-beta',
        path: '/els/new',
        ws: 'HQ',
        seat: 'H2',
        title: 'Worker-Beta',
        command: ['codex', '-m', 'sim-codex-model', '-p', 'fast'],
      },
    ]);
    assert.ok(printed.join('').includes('opened H1 in HQ on remote-alpha'));
    assert.ok(printed.join('').includes('opened H2 in HQ on remote-beta'));

    // Second run is idempotent: 0 new opens on local or remote hosts.
    localOpens.length = 0;
    remoteRequests.length = 0;
    const second = await workspaceUp(cfg, deps);
    assert.deepEqual(second, { exitCode: 0, message: 'els up: done' });
    assert.deepEqual(localOpens, []);
    assert.deepEqual(remoteRequests, []);
    unreachable = 'remote-beta';
    assert.deepEqual(await workspaceUp(cfg, deps), { exitCode: 1, message: 'els up: H2: remote host remote-beta is unavailable; no changes' });
    assert.deepEqual(localOpens, []);
    assert.deepEqual(remoteRequests, []);
    ctx.recorder.event('els.remote-workspace.converged', { localOpens: localOpens.length, remoteOpens: remoteRequests.length });
    return { ok: true };
  },
}];
