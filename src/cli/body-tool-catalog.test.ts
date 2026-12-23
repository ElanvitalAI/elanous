import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeEnv } from '../ux-sim/simkit/fake-env.js';

test('live parent catalog has no unexplained capsule omissions; MCP keeps its surface gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'body-parity-'));
  try {
    const result = execFileSync(process.execPath, ['-e', `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      import { parse } from 'yaml';
      import { buildCliAgentTools, withConfiguredWebSearch } from './src/cli/agent-cli.ts';
      import { buildBodyToolCatalog } from './src/cli/body-tool-catalog.ts';
      import { registerToolRuntime } from './src/tool-runtime/registry.ts';
      import { getUserConfig } from './src/user-config.ts';
      const table = parse(readFileSync('graphs/policies/body-tool-parity.yaml', 'utf8'));
      const spec = name => ({ name, description: name, parameters: { type: 'object' } });
      // Dynamic configured MCP tools need no per-tool capsule allowlist edit.
      for (const [id, surfaces] of [['fixture.read', ['mcp', 'tui']], ['private.read', ['mcp']], ['ParentCwdTool', ['mcp', 'tui']]]) {
        registerToolRuntime({ id, spec: spec(id), surfaces, run: async () => ({ ok: true }) });
      }
      const cfg = getUserConfig();
      const parent = withConfiguredWebSearch(buildCliAgentTools(cfg, { sessionId: 'parity', emitFeedback() {} }, process.env.TMPDIR), 'agent');
      const child = buildBodyToolCatalog(cfg, process.env.TMPDIR);
      const names = new Set(child.specs.map(s => s.name));
      const missing = specs => specs.filter(s => !names.has(s.name) && !table.exceptions[s.name]?.trim()).map(s => s.name);
      assert.deepEqual(missing([...parent.specs, spec('fixture.read')]), []);
      assert.deepEqual(missing([spec('FutureParentTool')]), ['FutureParentTool']);
      for (const [name, reason] of Object.entries(table.exceptions)) {
        assert(reason.trim().length > 0, name);
        assert(parent.specs.some(s => s.name === name), 'stale exception: ' + name);
      }
      for (const row of Object.values(table.capabilities)) {
        if (row.tool !== '<server>.<tool>') assert(names.has(row.tool), row.tool);
        assert(row.policy.trim().length > 0);
      }
      assert.equal(names.size, child.specs.length);
      assert(!names.has('private.read'));
      assert(!names.has('ParentCwdTool'));
      assert.deepEqual(await child.dispatch('fixture.read', {}), { ok: true });
      const cancelled = new AbortController(); cancelled.abort();
      await assert.rejects(child.dispatch('fixture.read', {}, { signal: cancelled.signal }), /cancelled/);
      console.log('parity checked');
    `], { encoding: 'utf8', env: fakeEnv({ PATH: process.env.PATH, HOME: root, TMPDIR: root,
      ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FIXED_SEARCH: '1',
    }) });
    expect(result).toContain('parity checked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
