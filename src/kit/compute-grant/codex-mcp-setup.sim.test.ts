// ATELIER-MCP-SURFACE-MIN C2 · GRANT-MESHY-IN-CODEX — one MCP server table in Codex config.toml shared by several apps, exact undo.
// 🔗 내부 문서 `COMPUTE-GRANT` §9j · No shadow mode: these scenes, then the Windows Codex desktop scene.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCodexMcpServer, codexMcpStatePath, mcpServerTable, undoCodexMcpServer, type McpServerSpec } from './codex-mcp-setup.js';
import { applyClassLlm, codexConfigPath, undoClassLlm, type ClassLlmSetup } from './codex-setup.js';

const KEY = 'studio-sim'; // the real key comes from graphs/policies/atelier-product.yaml — the kit has no default
const world = () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-mcp-'));
  mkdirSync(join(home, '.codex'), { recursive: true });
  const deps = { home, platform: 'linux' as const, env: {}, protect: () => {} };
  const cfg = () => codexConfigPath(home, {});
  return { home, deps, cfg, read: () => (existsSync(cfg()) ? readFileSync(cfg(), 'utf8') : null) };
};
const app = (home: string, name: string): McpServerSpec => {
  const exe = join(home, `${name}.exe`);
  writeFileSync(exe, '');
  return { command: exe, args: [join(home, `${name}-studio-mcp.js`), '--seats', join(home, 'seats.json')], env: { ELECTRON_RUN_AS_NODE: '1' }, tool_timeout_sec: 900 };
};

describe('Codex MCP server — one table · owner count · exact undo', () => {
  test('no config before → one table (command · args · env flag · timeout · no secret) → last owner leaves → no file again', () => {
    const w = world();
    const r = applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop');
    expect(r).toMatchObject({ ok: true, changed: true, owners: ['elanous-desktop'] });
    const text = w.read()!;
    expect(text.match(/\[mcp_servers\.studio-sim\]/g)).toHaveLength(1);
    expect(text).toContain('env = { ELECTRON_RUN_AS_NODE = "1" }');
    expect(text).toContain('tool_timeout_sec = 900');
    expect(text).not.toMatch(/egs_|sk-|token/i);
    expect(undoCodexMcpServer(KEY, w.deps, 'elanous-desktop')).toEqual({ restored: true, owners: [] });
    expect(w.read()).toBeNull();
    expect(existsSync(codexMcpStatePath(KEY, w.deps))).toBe(false);
  });

  test("the person's own config (BOM · CRLF · their own servers) comes back byte-for-byte", () => {
    const w = world();
    const original = '\uFEFFmodel = "gpt-x"\r\n\r\n[mcp_servers.their-tool]\r\ncommand = "their.exe"\r\n';
    writeFileSync(w.cfg(), original);
    applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop');
    expect(w.read()).toContain('[mcp_servers.their-tool]');
    undoCodexMcpServer(KEY, w.deps, 'elanous-desktop');
    expect(w.read()).toBe(original);
  });

  test('a second app does not add a second table · leaving keeps it while another owner remains · the last one restores', () => {
    const w = world();
    writeFileSync(w.cfg(), 'model = "gpt-x"\n');
    const desktop = app(w.home, 'elanous');
    applyCodexMcpServer(KEY, desktop, w.deps, 'elanous-desktop');
    const r2 = applyCodexMcpServer(KEY, app(w.home, 'atelier'), w.deps, 'atelier');
    expect(r2).toMatchObject({ ok: true, changed: false, owners: ['elanous-desktop', 'atelier'] });
    expect(w.read()!.match(/\[mcp_servers\.studio-sim\]/g)).toHaveLength(1);
    expect(w.read()).toContain(JSON.stringify(desktop.command)); // the first registration's command stays while its app exists
    expect(undoCodexMcpServer(KEY, w.deps, 'elanous-desktop')).toEqual({ restored: false, owners: ['atelier'] });
    expect(w.read()).toContain('[mcp_servers.studio-sim]');
    expect(undoCodexMcpServer(KEY, w.deps, 'atelier')).toEqual({ restored: true, owners: [] });
    expect(w.read()).toBe('model = "gpt-x"\n');
  });

  test("the registered app was removed (its command is gone) → the next owner's command takes over · same app again = no change", () => {
    const w = world();
    const gone = { ...app(w.home, 'elanous'), command: join(w.home, 'uninstalled', 'Elanous.exe') };
    applyCodexMcpServer(KEY, gone, w.deps, 'elanous-desktop');
    const atelier = app(w.home, 'atelier');
    expect(applyCodexMcpServer(KEY, atelier, w.deps, 'atelier')).toMatchObject({ ok: true, changed: true });
    expect(w.read()).toContain(JSON.stringify(atelier.command));
    expect(applyCodexMcpServer(KEY, atelier, w.deps, 'atelier')).toMatchObject({ ok: true, changed: false, owners: ['elanous-desktop', 'atelier'] });
  });

  test("a table of the person's own with the same key is never overwritten · a bad key or owner writes nothing", () => {
    const w = world();
    const own = '[mcp_servers.studio-sim]\ncommand = "mine.exe"\n';
    writeFileSync(w.cfg(), own);
    const r = applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop');
    expect(r).toMatchObject({ ok: false, changed: false });
    expect(w.read()).toBe(own);
    expect(applyCodexMcpServer('Bad Key', app(w.home, 'x'), w.deps, 'elanous-desktop')).toMatchObject({ ok: false });
    expect(applyCodexMcpServer(KEY, app(w.home, 'x'), w.deps, 'Not An Owner')).toMatchObject({ ok: false });
    expect(w.read()).toBe(own);
  });

  test('beside the class LLM setup: either undo order keeps the other part and the person\'s lines', async () => {
    const w = world();
    writeFileSync(w.cfg(), 'approval_policy = "on-request"\n');
    const llm: ClassLlmSetup = { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay', profile: 'elanous-class', envKey: 'ELANOUS_CLASS_TOKEN', model: 'openai/gpt-6-luna', wireApi: 'responses', key: 'egs_' + 'x'.repeat(32) };
    expect((await applyClassLlm(llm, w.deps, 'grant_a')).ok).toBe(true);
    applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop');
    await undoClassLlm(llm.envKey, w.deps, 'grant_a');
    expect(w.read()).toContain('[mcp_servers.studio-sim]');
    expect(w.read()).not.toContain('elanous-class-relay');
    undoCodexMcpServer(KEY, w.deps, 'elanous-desktop');
    expect(w.read()).not.toContain('mcp_servers.studio-sim');
    expect(w.read()).toContain('approval_policy = "on-request"');
  });

  // review r1 (#46493): the person edits the file between two registrations — their lines must survive the last undo, in either order
  for (const order of [['elanous-desktop', 'atelier'], ['atelier', 'elanous-desktop']] as const) {
    test(`no file → A registers → the person adds a line → B registers → ${order.join(' then ')} leave → the person's line stays (ours is gone)`, () => {
      const w = world();
      applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop');
      writeFileSync(w.cfg(), `${w.read()}\n[mcp_servers.their-tool]\ncommand = "their.exe"\n`);
      expect(applyCodexMcpServer(KEY, app(w.home, 'atelier'), w.deps, 'atelier')).toMatchObject({ ok: true, owners: ['elanous-desktop', 'atelier'] });
      expect(undoCodexMcpServer(KEY, w.deps, order[0])).toEqual({ restored: false, owners: [order[1]] });
      expect(undoCodexMcpServer(KEY, w.deps, order[1])).toEqual({ restored: true, owners: [] });
      const left = w.read();
      expect(left).toContain('[mcp_servers.their-tool]');
      expect(left).toContain('command = "their.exe"');
      expect(left).not.toContain('studio-sim');
    });
  }

  test("a person's own table under a single-quoted TOML key is theirs too — never overwritten", () => {
    const w = world();
    const theirs = "[mcp_servers.'studio-sim']\ncommand = \"mine.exe\"\n";
    writeFileSync(w.cfg(), theirs);
    expect(applyCodexMcpServer(KEY, app(w.home, 'elanous'), w.deps, 'elanous-desktop')).toMatchObject({ ok: false });
    expect(w.read()).toBe(theirs);
  });

  test('the table text quotes Windows paths as TOML basic strings', () => {
    expect(mcpServerTable(KEY, { command: 'C:\\Users\\a b\\AppData\\Local\\Programs\\Elanous\\Elanous.exe', args: ['C:\\x\\studio-mcp.js'] }))
      .toBe('[mcp_servers.studio-sim]\ncommand = "C:\\\\Users\\\\a b\\\\AppData\\\\Local\\\\Programs\\\\Elanous\\\\Elanous.exe"\nargs = ["C:\\\\x\\\\studio-mcp.js"]');
  });
});
