// Synthetic brain and service transports; real body, capsule, policy and tool dispatch.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBodyHandler, graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { createMcpProxyRuntime, createMcpToolAuthorizer } from '../../../mcp/proxy-runtime.js';
import { registerToolRuntime } from '../../../tool-runtime/registry.js';
import { BROWSER_CONTRACT_RUNTIMES, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { addWebSearchProvider } from '../../../web-search/index.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fakeEnv } from '../../simkit/fake-env.js';

const id = 'GOAL-SUBAGENT-TOOLS-PARITY-PROOF';
type Call = { name: string; args: Record<string, unknown> };
const bash = (command: string): Call => ({ name: 'Bash', args: { command } });
const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
async function exercise(root: string, edge: string) {
  const work = join(root, 'work'); mkdirSync(work, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  // gh network transport is a local executable; the real Bash dispatcher still gates the read command.
  const bin = join(root, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "pr list" ] || exit 9\nprintf "fixture-pr-read"\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const transport: string[] = [];
  const authorizer = createMcpToolAuthorizer();
  if (edge !== 'denied') authorizer.grant({ serverId: 'fixture', toolName: 'inspect' });
  registerToolRuntime(createMcpProxyRuntime({ serverId: 'fixture', mcpTool: { name: 'inspect', inputSchema: { type: 'object' } }, authorizer,
    client: { callTool: async () => { transport.push('mcp'); return { content: [{ type: 'text', text: 'fixture-mcp' }] }; } } }));
  addWebSearchProvider({ id: 'fixture-search', displayName: 'Fixture', available: () => true,
    async search() { transport.push('search'); return { providerName: 'Fixture', durationMs: 0,
      hits: [{ title: 'Fixture', url: 'https://example.invalid/proof', snippet: 'fixture-search' }] }; } });
  setBrowserContract(new BrowserContract(parseContractPolicy(), {
    present: body => body === 'desktop', visitDriver: async () => null, configDir: () => root,
    shotPath: () => '', now: () => 1,
    runTool: async tool => { transport.push(tool); return tool.endsWith('_state') ? { ok: true } :
      edge === 'browser-error' ? { ok: false, code: 'fixture-disconnected', output: 'fixture-browser-error' } : { ok: true, output: 'fixture-browser' }; },
  }));
  for (const runtime of BROWSER_CONTRACT_RUNTIMES) registerToolRuntime(runtime);
  const browser: Call = { name: 'browser', args: { tool: 'browser_act', args: { action: 'snapshot', body: 'desktop' } } };
  const mcp: Call = { name: 'fixture.inspect', args: {} };
  const calls: Call[] = edge === 'denied' ? [mcp] : edge === 'browser-error' ? [browser] : [
    { name: 'Write', args: { file_path: 'cell.txt', content: 'before' } },
    { name: 'Edit', args: { file_path: 'cell.txt', old_string: 'before', new_string: 'after' } },
    { name: 'Read', args: { file_path: 'cell.txt' } }, bash('pwd'),
    { name: 'Write', args: { file_path: 'cell.test.ts', content: "import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('proof', () => expect(readFileSync('cell.txt', 'utf8')).toBe('after'));\n" } },
    bash('bun test ./cell.test.ts'), bash('git add cell.txt cell.test.ts'), bash('git commit -m parity-proof'),
    bash('gh pr list --json number'), bash(`bun '${join(import.meta.dir, '../../../../bin/elanous.mjs')}' --help`),
    mcp, browser, { name: 'WebSearch', args: { query: 'tool parity proof', provider: 'fixture-search' } },
  ];
  const receipts: { name: string; args: Record<string, unknown>; result: any }[] = [];
  const seen = new Set<string>();
  const provider: LLMProvider = { name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() {},
    async *streamChat(_messages, opts) {
      for (const spec of opts?.tools ?? []) seen.add(spec.name);
      const call = calls.shift();
      if (call) yield { type: 'tool_call', id: `call-${calls.length}`, ...call } as LLMStreamEvent;
      else yield { type: 'text', delta: 'Finished.' };
    } };
  const door = graphSubagentDoor(async (args, opts) => {
    const factory = opts.buildChildToolCatalog;
    check(factory && opts.inheritGeneralPurposeToolCatalog, 'Graph body omitted its tool catalog');
    return dispatchAgent(args, { ...opts, provider, buildChildToolCatalog: cwd => {
      const catalog = factory!(cwd);
      return { ...catalog, dispatch: async (name, args) => {
        const result = await catalog.dispatch(name, args); receipts.push({ name, args, result }); return result;
      } };
    } });
  }, provider, {}, () => 1);
  const result = await createBodyHandler({ doors: { subagent: door }, installed: () => true })({
    graphId: id, runId: edge, nodeId: edge, outputs: {},
    input: { body: 'subagent', goal: 'Exercise the assigned workspace tools.', workdir: work },
    nodeInput: { allow_fallback: false }, signal: new AbortController().signal,
  });
  check(result.ok && result.outcome === (edge === 'happy' ? 'done' : 'failed'), JSON.stringify(result));
  check(calls.length === 0, 'Brain did not complete all tool calls');
  if (edge === 'denied') {
    check(receipts.some(receipt => receipt.name === mcp.name), 'MCP tool missing from capsule dispatcher');
    check(receipts[0]?.result?.classification === 'mcp-authorization-denied' && !transport.includes('mcp'), 'MCP grant was bypassed or denial lost');
  } else if (edge === 'browser-error') {
    check(seen.has('browser') && JSON.stringify(receipts).includes('fixture-browser-error'), 'Browser failure was hidden or browser absent');
  } else {
    for (const receipt of receipts) check(receipt.result?.ok !== false && !receipt.result?.error &&
      (receipt.name !== 'Bash' || receipt.result?.exitCode === 0), JSON.stringify(receipt));
    check(git('show', 'HEAD:cell.txt') === 'after' && readFileSync(join(work, 'cell.txt'), 'utf8') === 'after', 'Workspace edit/commit missing');
    for (const marker of ['fixture-pr-read', 'fixture-mcp', 'fixture-browser', 'fixture-search'])
      check(JSON.stringify(receipts).includes(marker), `Missing ${marker}`);
    check(transport.includes('mcp') && transport.includes('search'), 'External transports not reached');
    check(receipts.some(r => r.name === 'Bash' && String(r.args.command).endsWith('--help') && JSON.stringify(r.result).includes('elanous')), 'CLI read door did not run');
  }
  return { tools: [...seen], receipts, transport };
}
if (import.meta.main) {
  try { console.log(JSON.stringify(await exercise(process.argv[2]!, process.argv[3]!))); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id, title: 'Subagent exercises every body tool category through the production doors', edge: 'happy' },
  { id: 'SUBAGENT-TOOLS-PARITY-MCP-DENIED', title: 'Subagent observes MCP grant denial without a transport effect', edge: 'denied' },
  { id: 'SUBAGENT-TOOLS-PARITY-BROWSER-ERROR', title: 'Subagent observes browser transport failure through the browser door', edge: 'browser-error' },
].map(({ id, title, edge }) => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, edge); mkdirSync(root, { recursive: true });
  try {
    const output = execFileSync(process.execPath, [import.meta.path, root, edge], { encoding: 'utf8', env: fakeEnv({
      PATH: process.env.PATH, HOME: root, TMPDIR: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
    }) });
    ctx.recorder.event('subagent-parity', JSON.parse(output.trim().split('\n').at(-1)!)); return { ok: true };
  } catch (error) { return simWorldFailure(String(error), 'Expected body tool receipts and preserved policy outcomes'); }
} }));
