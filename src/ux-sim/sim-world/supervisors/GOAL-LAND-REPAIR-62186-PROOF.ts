import { runPwaStart } from '../../../cli/pwa-start.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62186-PROOF',
  title: 'PWA startup checks the actual LAN bind address',
  async run(ctx) {
    const urls: string[] = [];
    let unmounts = 0;
    const result = await runPwaStart({
      httpPort: 43123, httpHost: '192.0.2.10', preflightStaleServe: true, verifyListen: true,
      out: { log() {}, error() {} },
      bgLaunchFn: async () => ({ exitCode: 0 }),
      readShareSwitchFn: () => 'disabled',
      unmountServeFn: async () => { unmounts++; return { ok: true }; },
      fetchFn: (async (input: string | URL | Request) => {
        const url = String(input);
        urls.push(url);
        if (url !== 'http://192.0.2.10:43123/v1/health') throw new Error('wrong interface');
        return new Response('', { status: 200 });
      }) as typeof fetch,
    });
    ctx.recorder.event('lan-health', { exitCode: result.exitCode, urls, unmounts });
    if (result.exitCode !== 0 || unmounts !== 0 || urls.length !== 2 ||
        urls[0] !== 'http://192.0.2.10:43123/v1/health' || urls[1] !== 'http://192.0.2.10:43123/v1/health') {
      return simWorldFailure(`unexpected LAN startup: ${JSON.stringify({ exitCode: result.exitCode, urls, unmounts })}`, 'startup must preserve and verify the LAN listener');
    }
    return { ok: true };
  },
}];
