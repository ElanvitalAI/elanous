// ELS-WORKSPACE-DECLARATIVE-REMOTE-FU:
// Applies federation.yaml remote host, model, provider, profile, and custom title fields in `els up`,
// routing remote seats through ELS-REMOTE-FEDERATION (`createFederation.new`) across 2 remote hosts
// in a self-contained test universe.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { FEDERATION_YAML } from '../ux-sim/sim-world/els/declarative-remote-workspace.js';
import { parseWorkspaceConfig } from './workspace-config.js';
import { declarativeSeatLaunch, workspaceUp } from './workspace-up.js';

describe('ELS-WORKSPACE-DECLARATIVE-REMOTE-FU: remote host, model, profile, title via ELS-REMOTE-FEDERATION', () => {
  test('declarativeSeatLaunch builds argv and title for eln, Codex and Claude', () => {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/fed-remote-test/.elanous/federation.yaml');
    expect(parsed.errors).toEqual([]);
    const cfg = parsed.config!;

    expect(declarativeSeatLaunch(cfg.seats.OP!)).toEqual({
      title: 'HQ-Lead',
      command: ['eln', '--provider', 'openai-codex', '--model', 'sim-lead-model'],
    });
    expect(declarativeSeatLaunch(cfg.seats.H1!)).toEqual({
      title: 'Worker-Alpha',
      command: ['eln', '--provider', 'openai-codex', '--model', 'sim-worker-model'],
    });
    expect(declarativeSeatLaunch(cfg.seats.H2!)).toEqual({
      title: 'Worker-Beta',
      command: ['codex', '-m', 'sim-codex-model', '-p', 'fast'],
    });
    expect(declarativeSeatLaunch({ ...cfg.seats.OP!, runtime: 'claude', provider: undefined, model: 'sonnet' })).toEqual({
      title: 'HQ-Lead',
      command: ['claude', '--model', 'sonnet'],
    });
    expect(declarativeSeatLaunch({ ...cfg.seats.OP!, profile: 'lead' })).toEqual({ error: 'profile is not supported on runtime eln' });
  });

  test('applies local and remote declarations and reruns idempotently', async () => {
    const root = mkdtempSync(join(tmpdir(), 'els-declarative-remote-'));
    try {
      const result = await runSimWorlds({ worldId: 'els', seed: 1, engine: 'both',
        only: 'E-DECLARATIVE-REMOTE-WORKSPACE', stateRoot: root, runId: 'els-declarative-workspace', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('fails cleanly when remote federation transport is absent for a remote seat', async () => {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/fed-remote-test/.elanous/federation.yaml');
    const cfg = parsed.config!;
    const state = {
      workspaces: [{ id: 'ws-HQ', name: 'HQ', coordinatorSeat: 'OP' }],
      tabs: [{ id: 'tab-OP', workspaceId: 'ws-HQ', label: 'HQ-Lead' }],
      panes: [{ tab: 'tab-OP', pane: 'pane-OP', title: 'HQ-Lead', seat: 'OP', state: 'running', ptyId: 'pty-OP' }],
    };
    const res = await workspaceUp(cfg, {
      print: () => {},
      confirm: async () => 'approve',
      request: async () => ({ exitCode: 0, message: JSON.stringify(state) }),
      open: async () => ({ exitCode: 0, message: '{"pane":"p","existing":false}' }),
    });
    expect(res.exitCode).toBe(1);
    expect(res.message).toContain('remote federation transport not configured for host remote-alpha');
  });
});
