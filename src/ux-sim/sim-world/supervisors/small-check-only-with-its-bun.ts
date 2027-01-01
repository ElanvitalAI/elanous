// SERVER-BUN-PIN: the small size is for a server that has the Bun it was measured with. A server without that file checks with tsgo at tsgo's size.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keptBun, serverBunPolicy } from '../../../kit/server-bun/index.js';
import { slotCompiler } from '../../../kit/tsc-radius/index.js';
import { fileSlotPorts, loadTscRadiusPolicy, resolveCompiler, TYPE_CHECKER_FALLBACK, withTscSlot } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMALL-CHECK-ONLY-WITH-ITS-BUN',
  title: 'A widened check reserves the small size only on a server that keeps the measured Bun',
  async run(ctx) {
    const policy = loadTscRadiusPolicy(), check = serverBunPolicy().check;
    if (!check) return { ok: false, diff: 'the policy names no Bun for the check' };
    const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
    const tree = join(ctx.universeRoot, 'tree'), pkg = join(tree, 'node_modules', policy.compiler.tsgoPackage);
    put(join(pkg, 'package.json'), JSON.stringify({ version: policy.compiler.tsgoVersion })); put(join(pkg, 'bin/tsgo'), '');
    const reserves = (host: string, kept: string) => {
      const home = join(ctx.universeRoot, host); put(keptBun(home, kept), '');
      const slots = { ...policy.slots, dir: join(home, 'slots') }, ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 200, availableGb: 200 }) };
      const { compiler } = resolveCompiler(tree, policy, home);
      return withTscSlot('gate-full', host, () => ports.read().map(e => e.gb), () => {}, slotCompiler(compiler), 0, { policy: { ...policy, slots }, ports, largestChildGb: () => 0 });
    };
    // Only the server without the file says that it falls back, and it says it once.
    const said: string[] = [], error = console.error;
    console.error = (...line: unknown[]) => { said.push(line.join(' ')); };
    let got; try { got = { measured: reserves('measured', check), older: reserves('older', '1.4.2') }; reserves('older', '1.4.2'); } finally { console.error = error; }
    const falls = said.filter(l => l.startsWith(`${TYPE_CHECKER_FALLBACK} `));
    if (falls.length !== 1 || !falls[0]!.includes(keptBun('', check))) return { ok: false, diff: `the fallback was said ${falls.length} times: ${falls.join(' | ')}` };
    ctx.recorder.event('reserved', got);
    const want = { measured: [policy.slots.gbBun['gate-full']], older: [policy.slots.gbTsgo['gate-full']] };
    return JSON.stringify(got) === JSON.stringify(want) && policy.slots.gbBun['gate-full'] < policy.slots.gbTsgo['gate-full'] ? { ok: true } : { ok: false, diff: JSON.stringify({ got, want }) };
  },
}];
