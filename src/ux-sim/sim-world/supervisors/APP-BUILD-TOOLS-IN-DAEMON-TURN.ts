import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { resolveTurnRoutePin } from '../../../plugins/core/turn-route-pin.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/APP-BUILD-TOOLS-IN-DAEMON-TURN.yaml', import.meta.url), 'utf8')).fixture as {
  request: string; unrelated: string; expected: string; create: string;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-TOOLS-IN-DAEMON-TURN',
  title: 'Web and TUI app routes agree without granting artifact authority',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const web = toolSurface('chat');
      const tui = createChildPluginRoutes().hostTools;
      const webPin = resolveTurnRoutePin(fixture.request, web.specs)?.tool.name;
      const tuiPin = resolveTurnRoutePin(fixture.request, tui)?.tool.name;
      const unrelated = resolveTurnRoutePin(fixture.unrelated, web.specs)?.tool.name;
      const denied = await web.dispatch(fixture.create, {}, { cwd: ctx.universeRoot, signal: new AbortController().signal });
      ctx.recorder.event('app-routes.checked', { webPin, tuiPin, unrelated: unrelated ?? null, denied });
      return webPin === fixture.expected && tuiPin === webPin && !unrelated && (denied as { ok?: boolean }).ok === false
        ? { ok: true } : { ok: false, diff: 'route parity, unrelated input or authority gate failed' };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
