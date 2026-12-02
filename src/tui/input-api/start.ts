// ELN-INPUT-API — the one call entry.ts makes (내부 문서 `ELN-INPUT-API` §2 · §5 세 얼굴).
// 대표 12-02 17:0x «eln input 에 API 나 기타 입력 방법이 있어야 첨부나 기타 행위를 쉘 작업대에서 전달할 수 있지 않나요?»
//
// Observe: every request and answer is one `tui.input-api` debug line (bodies as length + sha256 only).
// Judge: env ELANOUS_ELS_PANE ⊕ ELANOUS_ELS_SOCKET (inside an els pane) ⊕ graphs/policies/eln-input.yaml ⊕ the person's
//        last key and open panels. Heal / hand off: outside els, with a malformed policy, or with a live eln already on
//        this pane's socket, no socket opens and one line says why — the els side then falls back (@path paste or
//        `no-input-api`). The TUI never fails because of this door.
import { basename, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { createElnInputApi } from './api.js';
import { composerPorts, type ElnInputComposerBinding } from './composer-port.js';
import { loadElnInputPolicy } from './policy.js';
import { elnInputSocketPath, startElnInputServer } from './server.js';

const log = (event: string, data: Record<string, unknown>): void => debug.log('tui.input-api', event, data);

/** The person's `eln.inputApi.allowSubmit === true` in the user config; anything else (or a read failure) = false. */
async function allowSubmitFromConfig(): Promise<boolean> {
  try {
    const { getUserConfig } = await import('../../user-config.js');
    const raw = getUserConfig().raw as { eln?: { inputApi?: { allowSubmit?: unknown } } } | undefined;
    return raw?.eln?.inputApi?.allowSubmit === true;
  } catch {
    return false;
  }
}

/** Opens this eln's input socket when it runs inside an els pane; null otherwise (never throws). */
export async function startElnInputApi(binding: ElnInputComposerBinding, env: NodeJS.ProcessEnv = process.env): Promise<{ close(): void } | null> {
  const path = elnInputSocketPath(env);
  if (!path) {
    if (env.ELANOUS_ELS_PANE?.trim() && env.ELANOUS_ELS_SOCKET?.trim()) log('not-started', { reason: 'pane id is not a file name' });
    return null;
  }
  const pane = basename(path, '.sock');
  try {
    const policy = loadElnInputPolicy();
    const api = createElnInputApi({
      policy,
      ports: composerPorts(binding),
      pasteDir: join(elanousStateRoot(), policy.pasteDir, pane),
      allowSubmit: allowSubmitFromConfig,
      log,
    });
    const server = await startElnInputServer({ path, maxBytes: policy.requestMaxBytes, handleLine: (line) => api.handleLine(line), log });
    if (!server) {
      api.dispose();
      return null;
    }
    log('listening', { pane });
    return {
      close() {
        server.close();
        api.dispose();
        log('closed', { pane });
      },
    };
  } catch (error) {
    log('not-started', { pane, reason: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
