import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = requirePwa('react') as { createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup(node: unknown): string };

const PWA_SRC = fileURLToPath(new URL('../../../../apps/pwa/src', import.meta.url));
const TERMINAL_DIR = join(PWA_SRC, 'components', 'terminal');
const LEGACY = ['XtermView', 'PtyLiveView', 'TuiMirrorView'] as const;
const LAZY_MODES = [['XtermView.lazy.tsx', 'own'], ['PtyLiveView.lazy.tsx', 'attach'], ['TuiMirrorView.lazy.tsx', 'mirror']] as const;

function legacyImporters(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') legacyImporters(path, found); continue; }
    if (!/\.tsx?$/.test(entry.name)) continue;
    const src = readFileSync(path, 'utf8');
    if (LEGACY.some((name) => new RegExp(`(?:from\\s+|import\\(\\s*|require\\(\\s*|mock\\.module\\(\\s*)['"](?:\\./|@/components/terminal/)${name}['"]`).test(src))) found.push(path);
  }
  return found;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-LEGACY-TERM-VIEW-MERGE',
  title: 'One TerminalView renders own / attach / mirror and the three legacy views have no importers',
  async run(ctx) {
    const viewModule = '../../../../apps/pwa/src/components/terminal/TerminalView.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { TerminalView } = await import(viewModule) as { TerminalView: unknown };
    const { DaemonContext } = await import(providerModule) as { DaemonContext: { Provider: unknown } };
    const acpOpened: string[] = [];
    const daemon = {
      client: { connectAcp: () => { acpOpened.push('connectAcp'); return {}; } },
      config: { baseUrl: 'http://daemon.sim', token: 'sim-token' },
      setSessionId: () => {},
    };
    const render = (props: Record<string, unknown>) => renderToStaticMarkup(
      React.createElement(DaemonContext.Provider, { value: daemon }, React.createElement(TerminalView, props)),
    );
    const attachClient = { streamTerminal: () => () => {}, snapshotTerminal: async () => ({ status: 'success', screen: '' }) };
    const terminal = { id: 'pty-sim', kind: 'codex', alive: true, correlationId: '', instance: 'test', sessionId: '', startedAt: 1, accessMode: 'read' };
    const own = render({ mode: 'own', sessionId: 'session-sim', terminalId: 'term-sim' });
    const attach = render({ mode: 'attach', terminal, client: attachClient, onClose: () => {} });
    const mirror = render({ mode: 'mirror', sessionId: 'session-sim' });
    const evidence = {
      own: own.includes('data-terminal-mode="own"') && own.includes('data-xterm-host'),
      attach: attach.includes('data-terminal-mode="attach"') && attach.includes('takeover'),
      mirror: mirror.includes('data-terminal-mode="mirror"') && mirror.includes('자기신고 화면 대기 중…') && !mirror.includes('takeover'),
      noNetworkOnRender: acpOpened.length === 0,
      legacyGone: LEGACY.every((name) => !existsSync(join(TERMINAL_DIR, `${name}.tsx`))),
      zeroImporters: legacyImporters(PWA_SRC).length === 0,
      lazyBound: LAZY_MODES.every(([file, mode]) => {
        const src = readFileSync(join(TERMINAL_DIR, file), 'utf8');
        return src.includes("import('./TerminalView')") && src.includes(`mode="${mode}"`);
      }),
    };
    ctx.recorder.event('pwa.desktop-legacy-term-view-merge', evidence);
    return Object.values(evidence).every(Boolean) ? { ok: true } : { ok: false, reason: 'terminal-view-merge-mismatch', diff: JSON.stringify(evidence) };
  },
}];
