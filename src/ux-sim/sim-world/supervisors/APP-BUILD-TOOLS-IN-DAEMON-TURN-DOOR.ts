import { spawnSync } from 'node:child_process';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { appendDaemonAppRoutes } from '../../../boot/daemon-tools/shared-app-tools.js';
import { resetDaemonPluginRoutesForTest } from '../../../boot/daemon-tools/plugin-routes.js';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { resolveTurnRoutePin } from '../../../plugins/core/turn-route-pin.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { ConfirmRequest } from '../../../hitl/confirm.js';
import type { SimWorldScenario } from '../types.js';

const request = '콘서트 티케팅 시스템 만들어 배포해줘';
const names = ['app_build_plan', 'app_build', 'app_deploy', 'app_create'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-TOOLS-IN-DAEMON-TURN-DOOR',
  title: 'Daemon app routes and human confirmation at the real dispatch door',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      ctx.recorder.event('app-build-door.check', { part, expected, observed });
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    setElanousConfigDir(ctx.universeRoot, 'flag');
    const calls: string[] = [];
    try {
      resetDaemonPluginRoutesForTest(options => createChildPluginRoutes({ ...options, dispatchGraph: async (_plugin, graph) => {
        calls.push(graph);
        return { graphId: graph, status: 'done', publicUrl: 'https://tix--m1.elanous.app/' };
      } }));
      const web = toolSurface('chat');
      const tui = createChildPluginRoutes().hostTools;
      const webNames = web.specs.map(s => s.name);
      const merged = web.specs.filter(s => s.name !== 'app_create');
      const added = appendDaemonAppRoutes(merged);
      const readonlyNames = toolSurface('readonly').specs.map(s => s.name);
      for (const name of names) {
        check(`C1 web ${name}`, 1, webNames.filter(n => n === name).length);
        check(`E1 readonly ${name}`, 0, readonlyNames.filter(n => n === name).length);
      }
      check('C1 route merge adds app_create', true, added.has('app_create') && merged.some(s => s.name === 'app_create'));
      const webPin = resolveTurnRoutePin(request, web.specs)?.tool.name ?? null;
      const tuiPin = resolveTurnRoutePin(request, tui)?.tool.name ?? null;
      check('C1 web route', 'app_build', webPin);
      check('C1 TUI route', 'app_build', tuiPin);
      check('E1 unrelated web route', null, resolveTurnRoutePin('오늘 날씨 알려줘', web.specs)?.tool.name ?? null);
      check('E1 unrelated TUI route', null, resolveTurnRoutePin('오늘 날씨 알려줘', tui)?.tool.name ?? null);
      const cards: ConfirmRequest[] = [];
      const dispatch = (answer: boolean | null, session: string) => web.dispatch('app_build', { ask: request }, {
        cwd: ctx.universeRoot, signal: new AbortController().signal, sessionId: session,
        verifiedOwner: { id: 'm1' },
        appDeploymentOwner: { appSlug: 'tix', memberId: 'm1', userSlug: 'u', plan: 'pro', entitlements: {} },
        surfaceHitlChannels: [{ name: 'pwa', request: async card => { cards.push(card); return answer; }, cancel: () => {} }],
      });
      const denied = await dispatch(false, 'denied') as { code?: string; buildComplete?: boolean };
      check('C1 confirmation card', true, cards.length === 1 && typeof cards[0]?.prompt === 'string' && cards[0].prompt.length > 0);
      check('E1 decline code', 'APP_BUILD_DECLINED', denied.code ?? null);
      check('E1 decline buildComplete', false, denied.buildComplete);
      check('E1 decline graph calls', 0, calls.length);
      const unanswered = await dispatch(null, 'unanswered') as { buildComplete?: boolean };
      check('E1 unanswered buildComplete', false, unanswered.buildComplete);
      check('E1 unanswered graph calls', 0, calls.length);
      const approved = await dispatch(true, 'approved') as { status?: string; buildComplete?: boolean };
      check('U1 approved status', 'published', approved.status ?? null);
      check('U1 approved buildComplete', true, approved.buildComplete);
      check('U1 approved graph', ['app-build'], calls);
      const git = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
      check('C1 source head', true, git.status === 0 && /^[a-f0-9]{40}$/.test(git.stdout.trim()));
      ctx.recorder.event('app-build-door.raw', { request, webNames, webPin, tuiPin, cards, denied, unanswered, approved, calls, head: git.stdout.trim() });
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      resetDaemonPluginRoutesForTest();
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
