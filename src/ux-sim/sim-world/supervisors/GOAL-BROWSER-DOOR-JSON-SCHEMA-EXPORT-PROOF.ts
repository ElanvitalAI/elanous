import assert from 'node:assert/strict';
import { Command } from 'commander';
import { exportBrowserSchema } from '../../../browser-shared/sdk.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { validateBrowserSpecs } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../../../tool-runtime/desktop-browser-catalog.js';
import type { SimWorldScenario } from '../types.js';

type Rows = ReturnType<typeof exportBrowserSchema>;
type ArgumentsSchema = { required: string[]; properties: Record<string, { type: string }> };
async function cli(args: string[]) {
  let output = '';
  const exits: number[] = [];
  const command = new Command().exitOverride().configureOutput({ writeOut: s => { output += s; }, writeErr: () => {} });
  registerDesktopVerbs(command, s => { output += s; }, code => exits.push(code), {});
  try { await command.parseAsync(args, { from: 'user' }); }
  catch (error) { if ((error as { code?: string }).code !== 'commander.helpDisplayed') throw error; }
  return { output, exits };
}
async function mcp(): Promise<Rows> {
  const reply = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'browser', arguments: {} } }, {});
  assert.equal(reply.error, undefined);
  const rows = (reply.result as { structuredContent: { tools: Rows } }).structuredContent.tools;
  return rows.filter(row => DESKTOP_BROWSER_TOOL_NAMES.some(name => name === row.name));
}
const proof = 'GOAL-BROWSER-DOOR-JSON-SCHEMA-EXPORT-PROOF';
function scene(id: string, title: string, check: () => Promise<void>): SimWorldScenario {
  return { id, title, async run({ recorder }) {
    try {
      await check();
      recorder.event('browser.schema.parity', { id, differences: 0 });
      return { ok: true };
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      recorder.event('browser.schema.drift', { id, message: error.message });
      return { ok: false, diff: error.message };
    }
  } };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene(proof, 'Every browser verb has identical CLI, MCP and SDK documentation', async () => {
    const sdk = exportBrowserSchema();
    assert.deepEqual(sdk.map(row => row.name), [...DESKTOP_BROWSER_TOOL_NAMES]);
    assert.ok(sdk.length > 0);
    const all = await cli(['schema']);
    assert.deepEqual(all.exits, []);
    assert.deepEqual(JSON.parse(all.output), sdk);
    const remote = await mcp();
    assert.equal(remote.length, sdk.length);
    for (const row of sdk) {
      assert.deepEqual(remote.find(tool => tool.name === row.name), row);
      const verb = row.name.slice('desktop_browser_'.length);
      assert.deepEqual(JSON.parse((await cli(['schema', verb])).output), [row]);
      const help = await cli([verb, '--help']);
      assert.ok(help.output.replace(/\s+/g, ' ').includes(row.description.replace(/\s+/g, ' ')), row.name + ' help description');
      assert.deepEqual(JSON.parse(help.output.split('\nArguments\n')[1]!), row.inputSchema);
    }
    // Pin semantics independently of the export, so three equally empty schemas cannot pass.
    const open = sdk.find(row => row.name === 'desktop_browser_open')!.inputSchema as ArgumentsSchema;
    assert.ok(open.required.includes('url'));
    assert.equal(open.properties.url?.type, 'string');
    // E1: Startup validation must fail if any verb in the schema mismatches the catalog.
    const specsMap = Object.fromEntries(sdk.map(row => [row.name, { name: row.name, description: row.description, parameters: row.inputSchema }]));
    validateBrowserSpecs(specsMap as Parameters<typeof validateBrowserSpecs>[0]);
    assert.throws(() => validateBrowserSpecs({
      ...specsMap,
      desktop_browser_open: { ...specsMap.desktop_browser_open!, name: 'desktop_browser_wrong' },
    } as Parameters<typeof validateBrowserSpecs>[0]), /Browser schema mismatch/);
  }),
  scene(proof + '-UNKNOWN', 'Unknown and empty verb inputs fail without returning a misleading schema', async () => {
    for (const verb of ['', 'not-a-browser-verb', '__proto__']) {
      assert.throws(() => exportBrowserSchema(verb), /Unknown browser verb/);
      const reply = await cli(['schema', verb]);
      assert.deepEqual(reply.exits, [1]);
      assert.match(reply.output, /Unknown browser verb/);
    }
    assert.deepEqual(JSON.parse((await cli(['schema', 'open'])).output), exportBrowserSchema('open'));
  }),
  scene(proof + '-MUTATION', 'A client editing its nested schema cannot poison subsequent documentation', async () => {
    const before = structuredClone(exportBrowserSchema('open'));
    const edited = exportBrowserSchema('open');
    // Synthetic SDK client corrupts both nested properties and the required array.
    const original = structuredClone(edited[0]!.inputSchema);
    try {
      const schema = edited[0]!.inputSchema as ArgumentsSchema;
      schema.properties.url = { type: 'null' };
      schema.required.length = 0;
      assert.deepEqual(exportBrowserSchema('open'), before);
      assert.deepEqual(JSON.parse((await cli(['schema', 'open'])).output), before);
      assert.deepEqual((await mcp()).filter(row => row.name === before[0]!.name), before);
    } finally {
      // Also restore the shared object when running the intentional no-clone mutation.
      Object.assign(edited[0]!.inputSchema, original);
    }
  }),
];
