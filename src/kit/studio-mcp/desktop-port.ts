import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CodexSetupDeps } from '../compute-grant/codex-setup.js';
import { connectElanousStudio, disconnectElanousStudio, studioServerKey, codexStatus, connectCodex, disconnectCodex, type StudioLocale, type StudioOwner, type CodexConnectRefusal } from './connect.js';
import {
  claudeDesktopPolicy,
  claudeStatus,
  connectClaude,
  disconnectClaude,
  type ClaudeConnectRefusal,
  type ClaudeDesktopDeps,
} from './claude-desktop.js';

export interface DesktopStudioMcpPort {
  connect(): Promise<{ ok: boolean; detail?: string }>;
  /** throws when it could not take the server off (the screen shows it as not finished and Disconnect retries) */
  disconnect(): Promise<void>;
  registered(): Promise<boolean>;
}

type PortDeps = {
  located: { command: string; entry: string };
  codex: CodexSetupDeps;
  seatsPath?: string;
};

export type StudioStatus =
  | { state: 'disconnected' | 'connected' | 'connected-with-other' }
  | { state: 'failed'; reason: CodexConnectRefusal | 'manual-config' | 'codex-missing' };

export function createDesktopStudioMcpPort(deps: PortDeps): DesktopStudioMcpPort {
  return createStudioMcpPort('elanous-desktop', deps);
}

export function createStudioMcpPort(owner: StudioOwner, deps: PortDeps): DesktopStudioMcpPort & {
  status(): Promise<StudioStatus>;
} {
  let refusal: CodexConnectRefusal | undefined;
  const { located, codex, seatsPath } = deps;
  return {
    connect: async () => {
      try {
        const r = await connectCodex(owner, {
          kitDeps: codex,
          command: located.command,
          entry: located.entry,
          ...(seatsPath ? { seatsPath } : {}),
        });
        refusal = r.ok ? undefined : r.code;
        return r.ok ? { ok: true } : { ok: false, detail: r.message };
      } catch (e) {
        refusal = 'config-error';
        return { ok: false, detail: String((e as Error)?.message ?? e).split('\n')[0] };
      }
    },
    disconnect: async () => {
      await disconnectCodex(owner, { kitDeps: codex });
      refusal = undefined;
    },
    async status() {
      if (refusal) return { state: 'failed', reason: refusal };
      const current = await codexStatus({ kitDeps: codex });
      if (current.status === 'manual-config' || current.status === 'codex-missing') {
        return { state: 'failed', reason: current.status };
      }
      if (current.status !== 'connected' || !current.owners.includes(owner)) return { state: 'disconnected' };
      return { state: current.owners.some(other => other !== owner) ? 'connected-with-other' : 'connected' };
    },
    registered: async () => {
      try {
        const status = await codexStatus({ kitDeps: codex });
        return status.status === 'connected' && status.owners.includes(owner);
      } catch { return false; }
    },
  };
}

export type ClaudeStudioStatus =
  | { state: 'not-installed' | 'disconnected' | 'connected' }
  | { state: 'failed'; reason: ClaudeConnectRefusal | 'manual-config' };

export type ClaudePortDeps = {
  located: { command: string; entry: string };
  claude?: ClaudeDesktopDeps;
  seatsPath?: string;
  locale?: StudioLocale;
};

export interface ClaudeStudioMcpPort extends DesktopStudioMcpPort {
  status(): Promise<ClaudeStudioStatus>;
  readonly downloadUrl: string;
}

export function createClaudeStudioMcpPort(owner: StudioOwner, deps: ClaudePortDeps): ClaudeStudioMcpPort {
  let refusal: ClaudeConnectRefusal | undefined;
  const { located, claude, seatsPath, locale } = deps;
  return {
    downloadUrl: claudeDesktopPolicy.download_url,
    connect: async () => {
      try {
        const r = await connectClaude(owner, {
          kitDeps: claude,
          command: located.command,
          entry: located.entry,
          ...(seatsPath ? { seatsPath } : {}),
          ...(locale ? { locale } : {}),
        });
        refusal = r.ok || r.code === 'not-installed' ? undefined : r.code;
        return r.ok ? { ok: true } : { ok: false, detail: r.message };
      } catch (e) {
        refusal = 'config-error';
        return { ok: false, detail: String((e as Error)?.message ?? e).split('\n')[0] };
      }
    },
    disconnect: async () => {
      try {
        const r = await disconnectClaude(owner, { kitDeps: claude, ...(locale ? { locale } : {}) });
        if (!r.ok) {
          refusal = r.code;
          throw new Error(r.message);
        }
        refusal = undefined;
      } catch (e) {
        refusal ??= 'config-error';
        throw e;
      }
    },
    async status(): Promise<ClaudeStudioStatus> {
      const current = await claudeStatus({ kitDeps: claude });
      if (current.status === 'not-installed') {
        refusal = undefined;
        return { state: 'not-installed' };
      }
      if ((refusal === 'server-key-taken' || refusal === 'server-edited') && current.status === 'disconnected') {
        refusal = undefined;
      }
      if (refusal) return { state: 'failed', reason: refusal };
      if (current.status === 'manual-config' || current.status === 'config-error') {
        return { state: 'failed', reason: current.status };
      }
      if (current.status === 'connected' && current.owners.includes(owner)) {
        return { state: 'connected' };
      }
      return { state: 'disconnected' };
    },
    registered: async () => {
      try {
        const current = await claudeStatus({ kitDeps: claude });
        return current.status === 'connected' && current.owners.includes(owner);
      } catch { return false; }
    },
  };
}

export type ElanousState = 'disconnectFailed' | 'missing' | 'disabled' | 'connected' | 'disconnected';
type ElanousResult = { state: ElanousState; error?: string };

export function createElanousStudioPort(
  options: Parameters<typeof connectElanousStudio>[0],
  installed?: () => boolean,
) {
  const path = join(options.configDir, 'config.json');
  const ledger = join(options.configDir, `.eln-mcp-${studioServerKey}.json`);

  let disconnectFailed = false;

  // Atelier also stores seats under this root. The directory alone is not evidence of Elanous.
  function status(): ElanousState {
    if (installed && !installed()) return 'missing';
    if (!existsSync(path)) return installed ? 'disconnected' : 'missing';
    try {
      const { mcp } = JSON.parse(readFileSync(path, 'utf8'));
      const rows = mcp?.servers?.filter((row: { id?: string }) => row?.id === studioServerKey);
      // Keep the refusal across focus changes until the user removes the row or retries,
      // even if the removal guide led the user to switch MCP off meanwhile.
      if (disconnectFailed && rows?.length) return 'disconnectFailed';
      disconnectFailed = false;
      if (mcp?.enabled === false) return 'disabled';
      if (rows?.length !== 1 || !existsSync(ledger)) return 'disconnected';
      const [row] = rows;
      const record = JSON.parse(readFileSync(ledger, 'utf8'));
      if (record.key !== studioServerKey || ![record.server, record.previous].some(own => isDeepStrictEqual(own, { ...row, enabled: true }))) return 'disconnected';
      return row.enabled === false ? 'disabled' : 'connected';
    } catch { return disconnectFailed ? 'disconnectFailed' : 'disconnected'; } // The writer validates strictly and supplies localized guidance.
  }

  return {
    status,
    configPath: path,
    async connect(): Promise<ElanousResult> {
      if (status() === 'missing') return { state: 'missing' };
      const result = await connectElanousStudio(options);
      if (result.ok) {
        disconnectFailed = false;
        return { state: status() };
      }
      if (result.code === 'mcp-disabled') return { state: 'disabled' };
      return { state: status(), error: result.message };
    },
    async disconnect(): Promise<ElanousResult> {
      const state = status();
      // An edited row no longer compares equal. Let the guarded writer check ownership.
      if (state === 'missing' || state === 'disabled' || (state === 'disconnected' && !existsSync(ledger))) return { state };
      const result = await disconnectElanousStudio(options);
      disconnectFailed = !result.restored;
      return { state: disconnectFailed ? 'disconnectFailed' : status() };
    },
  };
}
