import { formatPromote, promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RETURN-LOCAL-1900-2',
  title: 'Promote to mshq against synthetic devices without touching a real host',
  async run(ctx) {
    const calls: string[] = [];
    const runner: PromoteRunner = {
      lease: () => ({ holder: 'mshq', generation: 7, expired: false }),
      run(host, script) {
        calls.push(`${host}: ${script}`);
        if (host !== 'mshq') return { status: 1, stdout: '', stderr: 'wrong synthetic host' };
        if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=mshq', stderr: '' };
        if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) return {
          status: 0,
          stdout: JSON.stringify({ ok: true, tag: '20261208-190000', ageSeconds: 60, stale: false, dbs: 5, dbsOk: 5, bad: [], lint: 0 }),
          stderr: '',
        };
        const stdout = script.includes('s.bind(("127.0.0.1", 31416))') && !script.includes('nexus run') ? 'port=31416 available'
          : script.includes('HQ_PROMOTE_MIRROR_TAG=') ? 'promotion files=3 bytes=12B mirror=20261208-190000'
          : script.includes("config['hq'] = hq") ? 'hq.hostName=mshq'
          : script.includes('nexus run') ? 'health=200 port=31416 pid=42 listener_pid=42'
          : script.includes('steward mode rescue') ? '{"mode":"rescue"}' : 'OK';
        return { status: 0, stdout, stderr: '' };
      },
    };
    const result = promoteHq('mshq', true, runner);
    const numbered = result.lines.filter(line => /^[①②③④⑤⑥]/.test(line.step));
    const completed = numbered.map(line => ({ step: line.step, status: line.status }));
    const ok = result.ok && result.apply && result.host === 'mshq'
      && numbered.map(line => line.step[0]).join('') === '①②③④⑤⑥'
      && numbered.every(line => line.status === 'done')
      && result.lines.filter(line => line.step.startsWith('preflight')).length === 3
      && calls.some(call => call.includes('HQ_PROMOTE_MIRROR_TAG='))
      && calls.some(call => call.includes('nexus run'))
      && formatPromote(result).includes('apply');
    ctx.recorder.step('mshq-synthetic-promotion');
    ctx.recorder.event('hq.promote.apply', { target: 'mshq', completed, calls: calls.length, ok });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ completed, calls: calls.length, resultOk: result.ok }), reason: 'synthetic promotion did not complete all steps' };
  },
}];
