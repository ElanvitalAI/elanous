// GRANT-CLASS-WORKSPACE-REQUIRED (12-17) — `eln grant class` refuses when no provider workspace is named, so no seat key lands in
// the account Default workspace outside the workspace budget cap (fence 2). The guard runs before the store is opened: nothing
// (grant · code · key) exists after a refusal. `--workspace default` = the Default workspace on purpose (no workspace_id sent).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { classWorkspace, createClassGrant } from './cli.js';
import { openRouterKeysClient } from './llm-keys.js';
import { COMPUTE_GRANT_POLICY_PATH, loadGrantPolicy, parseGrantPolicy } from './policy.js';
import { GrantStore } from './store.js';

const API = 'https://openrouter.test/api/v1';
// source: release-idempotent.test.ts — the same spawned tree CLI in the test universe takes that long on a loaded host
const SPAWN_TIMEOUT_MS = 60_000;
const shipped = loadGrantPolicy();
const base = { label: 'Class credit', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: shipped.llmKeys.openrouter!.maxPerSeatMicros, perSeatMicros: shipped.llmKeys.openrouter!.maxPerSeatMicros,
  expiresAt: '2027-01-04T14:59:59.000Z', validFrom: null, keyPrefix: 'class' };

/** the `eln grant class` order: workspace guard first, then the grant row */
function issue(store: GrantStore, spec: typeof shipped.llmKeys.openrouter, flag: string | undefined) {
  const ws = classWorkspace(spec!, flag);
  if (!ws.ok) return ws;
  return createClassGrant(store, spec!, { ...base, workspace: ws.workspace });
}

function fakeProvider() {
  const creates: Array<string | null> = [];
  const fetch = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/workspaces') return Response.json({ data: [{ id: 'ws-default', slug: 'default' }, { id: 'ws-class', slug: 'sample-class-ws' }] });
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    creates.push(typeof body.workspace_id === 'string' ? body.workspace_id : null);
    return Response.json({ key: 'sk-or-v1-sample', data: { hash: `h${creates.length}` } });
  };
  return { creates, fetch };
}

describe('GRANT-CLASS-WORKSPACE-REQUIRED', () => {
  test('policy: both OpenRouter key providers require a workspace · no workspace unnamed → workspace-required · no grant, no key', () => {
    for (const id of ['openrouter', 'openrouter-relay']) expect(shipped.llmKeys[id]!.requireWorkspace).toBe(true);
    const spec = { ...shipped.llmKeys.openrouter!, workspace: null }; // a host overlay may name one — the shipped default does not
    const store = new GrantStore(':memory:');
    for (const flag of [undefined, '', '  ']) {
      const r = issue(store, spec, flag);
      expect(r).toMatchObject({ ok: false, code: 'workspace-required' });
      expect((r as { message: string }).message).toContain('Pick the provider workspace whose budget cap fences these keys: --workspace <slug>');
      expect((r as { message: string }).message).toContain('llm_keys.openrouter.workspace');
    }
    expect(store.grants().length).toBe(0); // no grant row → no code to redeem → no key is ever minted
  });

  test('a named workspace passes and keys are made in it · `--workspace default` passes and sends no workspace_id · a policy workspace passes', async () => {
    const spec = { ...shipped.llmKeys.openrouter!, workspace: null };
    const store = new GrantStore(':memory:');
    const named = issue(store, spec, 'sample-class-ws');
    expect(named).toMatchObject({ ok: true });
    expect(store.grant((named as { grant: { id: string } }).grant.id)!.workspace).toBe('sample-class-ws');
    const deliberate = issue(store, spec, 'default');
    expect(deliberate).toMatchObject({ ok: true });
    expect(classWorkspace({ ...spec, workspace: 'sample-class-ws' }, undefined)).toEqual({ ok: true, workspace: 'sample-class-ws' });
    expect(classWorkspace({ ...spec, requireWorkspace: false }, undefined)).toEqual({ ok: true, workspace: null });
    expect(store.grants().length).toBe(2);

    const or = fakeProvider();
    const exp = '2027-01-04T14:59:59.000Z';
    await openRouterKeysClient('mgmt', { apiBase: API, fetch: or.fetch as never, workspace: 'sample-class-ws' }).create({ name: 'class-001', limitUsd: 1, expiresAt: exp });
    await openRouterKeysClient('mgmt', { apiBase: API, fetch: or.fetch as never, workspace: 'default' }).create({ name: 'class-002', limitUsd: 1, expiresAt: exp });
    expect(or.creates).toEqual(['ws-class', null]);
  });

  test('fail-closed: a policy (or overlay) without the require_workspace line still requires a workspace · only `false` turns it off', () => {
    const raw = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')) as { llm_keys: Record<string, Record<string, unknown>> };
    for (const v of Object.values(raw.llm_keys)) { delete v.require_workspace; v.workspace = null; }
    const missing = parseGrantPolicy(raw).llmKeys.openrouter!;
    expect(missing.requireWorkspace).toBe(true);
    expect(classWorkspace(missing, undefined)).toMatchObject({ ok: false, code: 'workspace-required' });
    raw.llm_keys.openrouter!.require_workspace = false;
    expect(parseGrantPolicy(raw).llmKeys.openrouter!.requireWorkspace).toBe(false);
  });

  // the real tree CLI in an isolated config dir (test universe): both doors that make a key grant refuse before any secret or store
  for (const door of [
    ['grant', 'create', '--provider', 'openrouter', '--budget', '2', '--per-member', '1', '--expires', '2027-01-04'],
    ['grant', 'class', '--provider', 'openrouter', '--seats', '2', '--per-seat-limit', '1', '--valid-until', '2027-01-04'],
  ]) {
    test(`CLI ${door.slice(0, 2).join(' ')} without --workspace → exit 1 · workspace-required · no grant store written`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'grant-ws-required-'));
      try {
        const opts = { mode: 'spawn' as const, stateRoot: root, configRoot: root, allowPaths: [door.slice(0, 2)], env: { HOME: root } };
        const r = await simCli(['--config-dir', root, ...door], opts);
        expect(r.exitCode).toBe(1);
        expect(r.stderr).toContain('workspace-required');
        expect(existsSync(join(root, 'compute-grant', 'grants.db'))).toBe(false);
        expect(Bun.spawnSync(['find', root, '-name', 'grants.db']).stdout.toString().trim()).toBe('');
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, SPAWN_TIMEOUT_MS);
  }
});
