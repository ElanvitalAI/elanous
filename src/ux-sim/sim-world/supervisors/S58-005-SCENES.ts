import { PassThrough } from 'node:stream';
import { desktopHand } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import type { SimWorldScenario } from '../types.js';

const missingPosted: SimWorldScenario = {
  id: 'mac-apply-missing-posted',
  title: 'A missing posted count cannot authorize a retry',
  async run(ctx) {
    const { lineHelper } = await desktopHand();
    const stdout = new PassThrough();
    const requests: string[] = [];
    const helper = lineHelper('macos', {
      stdin: { write(line) {
        const request = JSON.parse(line);
        requests.push(request.op);
        stdout.write(JSON.stringify({ id: request.id, status: 'not-started', reason: 'test_refusal' }) + '\n');
      }, end() { stdout.end(); } },
      stdout, kill() {}, on() {},
    });
    try {
      if (!helper.apply) return { ok: false, diff: 'the helper has no apply door' };
      const result = await helper.apply({ verb: 'type', mode: 'background', text: 'sample' });
      if (requests.length !== 1 || requests[0] !== 'apply' || result.status !== 'applied-unknown' || result.retry !== false)
        return { ok: false, diff: JSON.stringify({ expected: { requests: ['apply'], status: 'applied-unknown', retry: false }, actual: { requests, result } }) };
      ctx.recorder.event('missing-posted', { status: result.status, retry: result.retry, requests: requests.length });
      return { ok: true };
    } finally { await helper.dispose(); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  missingPosted,
  { id: 'S58-005-SCENES', title: 'Available repaired finding scenes', run: missingPosted.run },
];
