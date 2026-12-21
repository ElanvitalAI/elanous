// Where the elanous-studio MCP server is on this machine — the ONE resolver (OP 12-15 · CLASS-CODEX-PRACTICE-CONNECT ⊕
// ELANOUS-INSTALLER-STUDIO-MCP-BUNDLE, which extends this file). Candidates in order: the installed app's bundled server
// (<resourcesPath>/studio-mcp/entry.cjs run by the app's own executable · ELECTRON_RUN_AS_NODE comes from studioServerSpec) ·
// the development checkout (bun runs apps/desktop/src/studio-mcp/entry.ts, the stdio entry). None → the first expected path,
// so the caller names it in one line (never a silent skip). No electron import here (root tsc): the caller passes the values.
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';

export interface StudioMcpLocateInput {
  execPath: string;                   // process.execPath (the installed app's executable)
  resourcesPath?: string | null;      // process.resourcesPath when packaged
  repoRoot?: string | null;           // development checkout root
  bunPath?: string;                   // development runner (default 'bun')
  exists?: (path: string) => boolean; // injectable existence check (default fs.existsSync)
}
export type StudioMcpLocated = { command: string; entry: string } | { missing: string };

function pathOpsFor(base: string) {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(base) ? win32 : { join, isAbsolute };
}

function bundledServerExists(path: string): boolean {
  try {
    const file = statSync(path);
    return file.isFile() && file.size > 0;
  } catch {
    return false;
  }
}

export function resolveStudioMcpServer(input: StudioMcpLocateInput): StudioMcpLocated {
  const exists = input.exists ?? existsSync;
  const tried: string[] = [];
  if (input.resourcesPath) {
    const ops = pathOpsFor(input.resourcesPath);
    const bundled = ops.join(input.resourcesPath, 'studio-mcp', 'entry.cjs');
    if ((input.exists ?? bundledServerExists)(bundled)) return { command: input.execPath, entry: bundled };
    tried.push(bundled);
  }
  if (input.repoRoot) {
    const ops = pathOpsFor(input.repoRoot);
    const dev = ops.join(input.repoRoot, 'apps', 'desktop', 'src', 'studio-mcp', 'entry.ts');
    // Codex needs an absolute command (studioServerSpec) — a bun that is not found here counts as no server, not a failing setup
    const bun = input.bunPath ?? 'bun';
    if (exists(dev) && ops.isAbsolute(bun) && exists(bun)) return { command: bun, entry: dev };
    tried.push(dev);
  }
  return { missing: tried[0] ?? 'studio-mcp/entry.cjs' };
}

// Packaged callers supply the same Electron process paths as the Codex port.
export function elanousStudioLocation(): StudioMcpLocateInput {
  const { execPath, resourcesPath } = process as NodeJS.Process & { resourcesPath?: string };
  if (resourcesPath) return { execPath, resourcesPath };
  return {
    execPath, repoRoot: join(import.meta.dirname, '../../..'),
    bunPath: process.versions.bun ? execPath : process.env.ELANOUS_BUN_PATH,
  };
}
