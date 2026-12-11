import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-PATH-LITERALS-RATCHET',
  title: 'Reject new home path literals',
  async run({ recorder }) {
    const diff = (line: string) => `+++ b/src/example.ts\n@@ -0,0 +1 @@\n+${line}\n`;
    const quiet = () => {};
    const baseline = runHostPathLiteralsGate({ diff: '', log: quiet });
    const rejected = runHostPathLiteralsGate({ diff: diff("join(homedir(),'new-bench')"), log: quiet });
    const routed = runHostPathLiteralsGate({ diff: diff("hostPath('evidence')"), log: quiet });
    recorder.event('host-path-literals.checked', { baseline, rejected, routed });
    return baseline === 0 && rejected === 1 && routed === 0
      ? { ok: true }
      : { ok: false, diff: `baseline=${baseline} rejected=${rejected} routed=${routed}` };
  },
}];
