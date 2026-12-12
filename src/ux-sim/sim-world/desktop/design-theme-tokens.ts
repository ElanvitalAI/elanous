import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TEST = 'apps/pwa/src/components/providers/ThemeProvider.test.tsx';
// A fixture independent of the event emitted by ThemeProvider.
const EXPECTED = { theme: 'nord-light', scope: { kind: 'organization', id: 'team/a' } };

type AppliedTheme = { theme: string; scope: { kind: string; id: string } };

/** Replay the observed event into the simulation's design state, not into the expected fixture. */
export function replayThemeApplied(event: AppliedTheme) {
  return { activeTheme: event.theme, scope: { ...event.scope } };
}

export function matchesExpectedTheme(state: ReturnType<typeof replayThemeApplied>): boolean {
  const theme = typeof state.activeTheme === 'string' ? state.activeTheme.trim() : '';
  const kind = typeof state.scope?.kind === 'string' ? state.scope.kind.trim() : '';
  const id = typeof state.scope?.id === 'string' ? state.scope.id.trim() : '';
  if (!theme || !kind || !id) return false;
  return theme === EXPECTED.theme
    && kind === EXPECTED.scope.kind
    && id === EXPECTED.scope.id;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-THEME-TOKENS-3',
    title: 'Replay the scoped applied-theme event against an independent design expectation',
    async run(ctx) {
      const child = Bun.spawn(sceneChildTestCommand(['--test-name-pattern', 'scoped selection reports the applied theme and scope', TEST]), {
        cwd: ROOT,
        env: sceneChildTestEnv(),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = stdout + stderr;
      const eventLine = output.split(/\r?\n/).find((line) => line.startsWith('design.theme.applied '));
      if (exit !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output) || !eventLine) {
        return { ok: false, diff: `focused ThemeProvider event test failed: ${output.slice(-600)}` };
      }
      let event: AppliedTheme;
      try {
        event = JSON.parse(eventLine.slice('design.theme.applied '.length)) as AppliedTheme;
      } catch {
        return { ok: false, diff: `invalid applied theme event: ${eventLine}` };
      }
      if (typeof event?.theme !== 'string' || typeof event.scope?.kind !== 'string' || typeof event.scope?.id !== 'string') {
        return { ok: false, diff: `malformed applied theme event: ${eventLine}` };
      }
      ctx.recorder.event('design.theme.applied', event);
      const observed = replayThemeApplied(event);
      return matchesExpectedTheme(observed)
        ? { ok: true }
        : { ok: false, diff: `expected ${JSON.stringify(EXPECTED)}; observed ${JSON.stringify(observed)}` };
    },
  },
];
