// The app window as a page test and a scene see it: the real AppShell around the real cells page or another page that has a list, with
// the router's place given by hand. Used by LeftMenu.test.tsx and src/ux-sim/sim-world/desktop/ONE-LEFT-MENU.ts.
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { AppShell } from './AppShell';
import { CellShell } from '@/components/cells/CellShell';

const quiet = { kind: 'quiet' } as const;

export function AppWindow({ path, pushes }: { path: string; pushes?: string[] }) {
  const router = { push: (href: string) => { pushes?.push(href); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  return (
    <PathnameContext.Provider value={path}>
      <AppRouterContext.Provider value={router}>
        <ThemeProvider>
        <AppShell activity={quiet}>
          {path === '/chat/'
            ? <CellShell desktopSpaces navigation={(mode) => <p data-list-of={mode}>{`list of ${mode}`}</p>} Terminal={() => null}><p>conversation</p></CellShell>
            : <p data-page={path}>{path}</p>}
        </AppShell>
        </ThemeProvider>
      </AppRouterContext.Provider>
    </PathnameContext.Provider>
  );
}
