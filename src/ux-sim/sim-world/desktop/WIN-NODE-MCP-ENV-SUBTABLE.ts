// WIN-NODE-MCP-ENV-SUBTABLE — #47505: a Codex MCP server Elanous manages may carry its env as a `[mcp_servers.<name>.env]`
// sub-table (a person hand-edited it). One real `doctor --fix` (applyDoctorFixes → installWinNativeNode → codexMcpPaths) over a
// synthetic Windows host must then:
//   1. validate (the fix row is `fixed`, managed Node resolves first through every repaired PATH) ·
//   2. prepend the managed Node dir exactly once in place, keeping the person's own path entries, comments and keys ·
//   3. leave an inline `env = { … }` managed server in its inline shape and the person's own server byte-identical ·
//   4. leave a managed server with no env.PATH without a PATH (it keeps inheriting the verified child PATH) ·
//   5. do nothing on a second run.
// The expected values are literals below, not read back from the product. A mutation (the same checks over the config as it
// was before the fix — what a disabled sub-table repair leaves behind) must fail them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { applyDoctorFixes, planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { applyCodexMcpServer } from '../../../kit/compute-grant/codex-mcp-setup.js';
import {
  defaultInstallExtractedDir,
  loadWinNativeNodePolicy,
  normalizeWinPathKey,
  type WinNodeInstallDeps,
} from '../../../platform/win-node-install.js';
import type { SimWorldScenario } from '../types.js';

// Independent literals.
const INSTALL_DIR = 'C:\\Users\\student\\AppData\\Local\\elanous\\tools\\node';
const MACHINE_PATH = 'C:\\Windows\\System32;C:\\Program Files\\nodejs';
const USER_TOOLS = 'C:\\Tools';
const SYSTEM_NODE = 'C:\\Program Files\\nodejs\\node.exe';
const SUB_PATH = `${MACHINE_PATH};${USER_TOOLS}`;
const POLICY = loadWinNativeNodePolicy();
const SHASUMS_URL = `https://nodejs.org/dist/${POLICY.version}/SHASUMS256.txt`;
const ZIP_URL = `https://nodejs.org/dist/${POLICY.version}/node-${POLICY.version}-win-x64.zip`;

interface Host {
  env: NodeJS.ProcessEnv;
  files: Map<string, string>;
  userPath: string;
  machineWrites: number;
  downloads: string[];
}

const same = (a: string, b: string) => normalizeWinPathKey(a) === normalizeWinPathKey(b);
const hostHas = (h: Host, p: string) => [...h.files.keys()].some(k => same(k, p));
const hostVersion = (h: Host, p: string) => [...h.files.entries()].find(([k]) => same(k, p))?.[1] ?? null;
const isPowerShell = (cmd: string) => /(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/i.test(cmd);

function resolveOnPath(h: Host, name: string, path: string): string | null {
  const names = name.includes('.') ? [name] : [`${name}.exe`, `${name}.cmd`];
  for (const raw of path.split(';')) {
    const dir = raw.trim().replace(/[\\/]+$/, '');
    if (!dir) continue;
    for (const file of names) {
      const hit = [...h.files.keys()].find(k => same(k, win32.join(dir, file)));
      if (hit) return hit;
    }
  }
  return null;
}

function winNodeDeps(h: Host): WinNodeInstallDeps {
  const staged = new Map<string, string>();
  const zip = new TextEncoder().encode(POLICY.version);
  const digest = createHash('sha256').update(zip).digest('hex');
  return {
    platform: 'win32',
    arch: 'x64',
    env: h.env,
    locale: 'en',
    exists: p => hostHas(h, p) || staged.has(p),
    getUserPath: () => h.userPath,
    setUserPath: next => { h.userPath = next; return true; },
    broadcastEnvChange: () => true,
    fetchText: url => {
      h.downloads.push(url);
      return url === SHASUMS_URL ? { ok: true, text: `${digest}  node-${POLICY.version}-win-x64.zip\n` } : { ok: false, error: `unexpected ${url}` };
    },
    fetchBytes: url => {
      h.downloads.push(url);
      if (url.endsWith('.sig')) return { ok: true, bytes: new TextEncoder().encode('sig') };
      return url === ZIP_URL ? { ok: true, bytes: zip } : { ok: false, error: `unexpected ${url}` };
    },
    verifySignature: () => true,
    mkdtemp: prefix => prefix + 'sim',
    writeFile: (p, data) => { staged.set(p, typeof data === 'string' ? data : new TextDecoder().decode(data)); },
    extractZip: (zipPath, dest) => {
      const inner = win32.join(dest, win32.basename(zipPath, '.zip'));
      const payload = staged.get(zipPath);
      if (!payload) return { ok: false };
      staged.set(win32.join(inner, 'node.exe'), payload);
      staged.set(win32.join(inner, 'npm.cmd'), '11.2.0');
      staged.set(win32.join(inner, 'npx.cmd'), '11.2.0');
      return { ok: true };
    },
    installExtractedDir: (src, dest) => defaultInstallExtractedDir(src, dest, (from, to) => {
      for (const file of ['node.exe', 'npm.cmd', 'npx.cmd']) {
        const contents = staged.get(win32.join(from, file));
        if (!contents) throw new Error('missing staged ' + file);
        h.files.set(win32.join(to, file), contents);
      }
    }),
    removeTree: () => { staged.clear(); },
    renameDir: (from, to) => {
      const prefix = normalizeWinPathKey(from) + '\\';
      for (const [k, v] of [...h.files.entries()].filter(([k]) => normalizeWinPathKey(k).startsWith(prefix))) {
        h.files.delete(k);
        h.files.set(win32.join(to, k.slice(from.length + 1)), v);
      }
    },
    now: () => Date.UTC(2026, 11, 20, 9, 0, 0),
    run: (cmd, args, env) => {
      const script = args.join(' ');
      if (isPowerShell(cmd) && /Machine|LocalMachine/.test(script)) {
        if (/SetValue|SetEnvironmentVariable/.test(script)) h.machineWrites++;
        if (script.includes("GetEnvironmentVariable('Path','Machine')")) return { code: 0, stdout: [h.env.PATH, h.userPath].filter(Boolean).join(';') };
      }
      if (cmd === 'wsl.exe') return { code: 1, stdout: '' };
      if (cmd === 'where' && args[0]) {
        const hits = (env?.PATH ?? h.env.PATH ?? '').split(';').map(dir => resolveOnPath(h, args[0]!, dir)).filter(Boolean);
        return hits.length ? { code: 0, stdout: hits.join('\r\n') } : { code: 1, stdout: '' };
      }
      if (cmd === 'cmd' && args[0] === '/d' && args[1] === '/c' && args[2] && args[3] === '-v') {
        const ver = hostVersion(h, resolveOnPath(h, args[2], env?.PATH ?? '') ?? args[2]);
        return ver ? { code: 0, stdout: `${ver}\r\n` } : { code: 1, stdout: '' };
      }
      if (args[0] === '-v') {
        const ver = hostVersion(h, cmd);
        return ver ? { code: 0, stdout: `${ver}\r\n` } : { code: 1, stdout: '' };
      }
      return null;
    },
  };
}

/** Swap the first `env = …` line of `[mcp_servers.<key>]` for the given text. */
function rewriteEnv(config: string, key: string, replacement: string): string {
  const at = config.indexOf(`[mcp_servers.${key}]\n`);
  assert.ok(at >= 0, `managed table for ${key} exists`);
  const head = config.slice(0, at);
  const tail = config.slice(at).replace(/^env = .*$/m, () => replacement);
  assert.notEqual(head + tail, config, `env line of ${key} was replaced`);
  return head + tail;
}

type Servers = Record<string, { command?: string; env?: Record<string, string> }>;
const serversOf = (text: string) => (Bun.TOML.parse(text) as { mcp_servers: Servers }).mcp_servers;
const dirCount = (path: string) => path.split(';').filter(e => e.toLowerCase() === INSTALL_DIR.toLowerCase()).length;

const USER_TEXT = String.raw`model = "keep"
[mcp_servers.personal]
command = "npx"
env = { KEEP = "yes", PATH = 'C:\Tools' } # personal`;

/** Every done-when line, against the config text. Throws on the first one that does not hold. */
function checkRepaired(text: string) {
  // The person's own server table stays byte-identical, in front.
  assert.ok(text.startsWith(USER_TEXT + '\n'), 'personal MCP table untouched');
  // Sub-table form: still a sub-table, comments and keys kept, user path kept, managed Node first and once.
  assert.ok(text.includes('[mcp_servers.subtbl.env]') && text.includes('# hand-edited') && text.includes('# mine'), 'sub-table shape kept');
  const servers = serversOf(text);
  assert.equal(servers.subtbl!.env!.PATH, `${INSTALL_DIR};${SUB_PATH}`);
  assert.equal(dirCount(servers.subtbl!.env!.PATH!), 1);
  assert.equal(servers.subtbl!.env!.KEEP, 'yes');
  // Inline env form stays inline and gets the same single prepend.
  assert.ok(/^env = \{ KEEP = "yes", PATH = ".*" \}$/m.test(text.slice(text.indexOf('[mcp_servers.inl]'))), 'inline shape kept');
  assert.ok(!text.includes('[mcp_servers.inl.env]'));
  assert.equal(servers.inl!.env!.PATH, `${INSTALL_DIR};${MACHINE_PATH}`);
  assert.equal(dirCount(servers.inl!.env!.PATH!), 1);
  // A managed server without env.PATH keeps inheriting: no PATH is pinned.
  assert.equal(Object.hasOwn(servers.inherit!.env!, 'PATH'), false);
  assert.equal(servers.inherit!.env!.KEEP, 'yes');
  assert.equal(servers.personal!.env!.PATH, USER_TOOLS);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NODE-MCP-ENV-SUBTABLE',
    title: 'doctor --fix prepends managed Node to PATH in [mcp_servers.X.env] sub-tables',
    async run(ctx) {
      const profile = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'node-mcp-subtable-'));
      try {
        const config = join(profile, 'config.toml');
        writeFileSync(config, USER_TEXT);
        const host: Host = {
          env: {
            LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local', APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
            USERPROFILE: 'C:\\Users\\student', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)',
            SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'AMD64', PATH: MACHINE_PATH, CODEX_HOME: profile,
          } as Record<string, string> as NodeJS.ProcessEnv,
          files: new Map([[SYSTEM_NODE, 'v20.0.0']]),
          userPath: '',
          machineWrites: 0,
          downloads: [],
        };
        // Three servers Elanous manages (it writes them inline), then the person reshapes two of them.
        const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
        for (const [key, env] of [['subtbl', { KEEP: 'yes', PATH: SUB_PATH }], ['inl', { KEEP: 'yes', PATH: MACHINE_PATH }],
          ['inherit', { KEEP: 'yes' }]] as const) {
          assert.equal(applyCodexMcpServer(key, { command: 'npx', args: [], env }, setup, 'desktop').ok, true, key);
        }
        let text = rewriteEnv(readFileSync(config, 'utf8'), 'subtbl',
          `[mcp_servers.subtbl.env]\n# hand-edited\nKEEP = "yes"\nPATH = '${SUB_PATH}' # mine`);
        text = rewriteEnv(text, 'inherit', '[mcp_servers.inherit.env]\nKEEP = "yes"');
        writeFileSync(config, text);
        const before = serversOf(text);
        assert.equal(before.subtbl!.env!.PATH, SUB_PATH);
        assert.equal(Object.hasOwn(before.inherit!.env!, 'PATH'), false);
        assert.throws(() => checkRepaired(text), 'the unrepaired config must not satisfy the checks (mutation)');

        // ONE doctor --fix operation at the real entry point.
        const deps = {
          env: host.env,
          home: host.env.USERPROFILE!,
          arch: 'x64',
          readiness: { platform: 'win32' as const, rgOnPath: true, codexOnPath: true, nodeOnPath: false },
          winNode: winNodeDeps(host),
        } satisfies DoctorFixDeps;
        const planned = planDoctorFixes(deps).items.find(i => i.id === 'win-node');
        assert.equal(planned?.status, 'fixable');
        const applied = applyDoctorFixes(deps, true, new Set(['win-node']));
        const row = applied.items.find(i => i.id === 'win-node');
        assert.equal(row?.result, 'fixed', JSON.stringify(row));
        assert.equal(applied.exitCode, 0);
        assert.equal(host.machineWrites, 0, 'Machine PATH is never written');

        const fixed = readFileSync(config, 'utf8');
        checkRepaired(fixed);
        assert.notEqual(fixed, text);
        ctx.recorder.event('win.node.mcp-env-subtable.fixed', { servers: 3 });

        // Re-run: nothing left to do and not one byte of the repaired config moves.
        const downloads = host.downloads.length;
        assert.equal(planDoctorFixes(deps).items.find(i => i.id === 'win-node'), undefined);
        const again = applyDoctorFixes(deps, true, new Set(['win-node']));
        assert.ok(again.items.every(i => i.id !== 'win-node' || i.result === 'skipped'));
        assert.equal(readFileSync(config, 'utf8'), fixed);
        assert.equal(host.downloads.length, downloads);
        assert.throws(() => checkRepaired(text), 'mutation: disabled sub-table repair leaves the config red');
        ctx.recorder.event('win.node.mcp-env-subtable.mutation');
        return { ok: true };
      } finally {
        rmSync(profile, { recursive: true, force: true });
      }
    },
  },
];
