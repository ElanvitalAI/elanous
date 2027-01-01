import { createRequire } from 'node:module';
import { ThemeProvider } from '../../../../apps/pwa/src/components/providers/ThemeProvider';
import { AppShell } from '../../../../apps/pwa/src/components/shell/AppShell';
import { CellShell } from '../../../../apps/pwa/src/components/cells/CellShell';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement: h } = requirePwa('react');
const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime');
const { PathnameContext } = requirePwa('next/dist/shared/lib/hooks-client-context.shared-runtime');

export function ChatOpensWindow(props: Record<string, unknown>) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return h(PathnameContext.Provider, { value: '/chat/' }, h(AppRouterContext.Provider, { value: router }, h(ThemeProvider, null,
    h(AppShell, { activity: { kind: 'quiet' } }, h(CellShell, props)))));
}
