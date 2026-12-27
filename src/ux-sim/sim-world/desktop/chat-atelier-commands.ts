import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { connectElanousStudio, disconnectElanousStudio, studioServerKey } from '../../../kit/studio-mcp/connect.js';
import { reloadUserConfig } from '../../../user-config.js';
import { registerMcpClients } from '../../../nexus/boot/register-mcp-clients.js';
import { listToolRuntimes } from '../../../tool-runtime/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ATELIER-COMMANDS',
  title: 'New Atelier connections expose the registry to chat',
  async run(ctx) {
    const configDir = join(ctx.universeRoot, 'chat-atelier-config');
    await mkdir(configDir, { recursive: true });
    const result = await connectElanousStudio({ configDir });
    assert.equal(result.ok, true);
    const server = reloadUserConfig(join(configDir, 'config.json')).mcp?.servers?.[0];
    assert.ok(server && server.transport === 'stdio');
    const expected = ['gen3d', 'open.in_atelier', 'booth.place', 'panel.generate', 'image', 'video', 'booth.render', 'export.psd', 'promo.make', 'concept.propose', 'concept.choose', 'project.open', 'project.list', 'project.save', 'proposal.make', 'booth.edit', 'booth.state', 'pavilion.one-run'];
    const free = ['open.in_atelier', 'booth.place', 'panel.generate', 'booth.render', 'export.psd', 'concept.propose', 'concept.choose', 'promo.make', 'pavilion.one-run', 'project.save', 'project.open', 'project.list', 'proposal.make', 'booth.edit', 'booth.state'];
    assert.deepEqual(server.authorizedTools, free);
    assert.deepEqual(server.askTools, expected.filter(name => !free.includes(name)));
    const child = Bun.spawn(server.command, { cwd: configDir, env: { ...process.env, ...server.env }, stdin: new Blob([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n']), stdout: 'pipe', stderr: 'pipe' });
    const [output, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    assert.equal(exit, 0, stderr);
    assert.deepEqual(JSON.parse(output).result.tools.map((tool: { name: string }) => tool.name), expected);
    const handle = await registerMcpClients({ servers: [server], logger: { info() {}, warn() {} } });
    try {
      assert.equal(handle.perServer[studioServerKey]?.status, 'ready');
      const ids = listToolRuntimes('tui').map(tool => tool.id);
      for (const name of expected) assert.ok(ids.includes(`${studioServerKey}.${name}`), name);
      ctx.recorder.event('desktop.check', { registryCommands: expected.length, chatCommands: expected.length });
    } finally { await handle.shutdown(); }
    assert.equal((await disconnectElanousStudio({ configDir })).restored, true);
    return { ok: true };
  },
}];
