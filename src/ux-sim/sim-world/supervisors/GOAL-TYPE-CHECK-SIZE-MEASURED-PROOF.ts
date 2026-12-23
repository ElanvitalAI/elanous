// Done-when: Three type checks no longer share one host that holds two of their real size, and a host that ran one check still runs one.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TYPE-CHECK-SIZE-MEASURED-PROOF',
  title: 'A type check reserves the size its last runs really had',
  async run(ctx) {
    const base = loadTscRadiusPolicy(), fail = (diff: string) => ({ ok: false as const, diff });
    const host = (name: string, totalGb: number, availableGb: number) => {
      const policy = { ...base, slots: { ...base.slots, dir: join(ctx.universeRoot!, name) } };
      const ports = { ...fileSlotPorts(policy.slots, () => {}, true), memory: () => ({ totalGb, availableGb }) };
      const check = <T>(body: () => T, grewGb = 0) => {
        let asked = 0;
        return withTscSlot('affected', 'scene', body, () => {}, 'tsgo', 0, { policy, ports, largestChildGb: () => asked++ ? grewGb : 0 });
      };
      const runs = (): unknown => check(() => check(() => check(() => 3)));   // three at the same moment
      return { policy, check, runs, seats: () => ports.read().map(e => e.gb) };
    };
    // 12-23 15:09, a 61 GB host: reserved at 5 GB each, all three came in and grew to 49 GB together.
    const big = host('big', 61, 58), before = big.runs();
    for (const gb of [19, 15, 15]) big.check(() => null, gb);
    const after = big.runs() as { refused?: string }, two = big.check(() => big.check(() => big.seats()));
    // Edge: a small host has no room for two, and still runs the one it ran before, also with little memory free.
    const small = host('small', 30, 28), tight = host('tight', 30, 14);
    for (const h of [small, tight]) h.check(() => null, 19);
    const one = small.check(() => small.seats()), least = tight.check(() => tight.seats()), pair = small.check(() => small.check(() => 2)) as { refused?: string };
    // Edge: one run far out of line moves the size only when it is no longer one in ten; a damaged file is no measurement.
    const odd = host('odd', 61, 58);
    for (let i = 0; i < 25; i++) odd.check(() => null, i === 24 ? 40 : 8);
    const usual = odd.check(() => odd.seats());
    writeFileSync(join(odd.policy.slots.dir, 'size-tsgo-affected.json'), '{"cut');
    const damaged = odd.check(() => odd.seats());
    // A real child of 1.3 GB is measured by the system itself.
    const real = join(ctx.universeRoot!, 'real');
    const script = `import { withTscSlot } from ${JSON.stringify(resolve(import.meta.dir, '../../../kit/tsc-radius/live.ts'))}; import { spawnSync } from 'node:child_process';
      withTscSlot('affected', 'scene', () => spawnSync('sh', ['-c', '"$0" -e "Buffer.alloc(1.3 * 2 ** 30, 1)"; true', process.execPath]), () => {}, 'tsgo', 0, { ports: undefined });`;
    writeFileSync(join(ctx.universeRoot!, 'real.ts'), script);
    const child = spawnSync(process.execPath, [join(ctx.universeRoot!, 'real.ts')], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TSC_SLOT_DIR: real, ELANOUS_TSC_SLOTS: '1' } });
    let measured: number[] = [];
    try { measured = JSON.parse(readFileSync(join(real, 'size-tsgo-affected.json'), 'utf8')) as number[]; } catch { /* judged below */ }
    ctx.recorder.event('type-check-size', { before, after, two, one, least, pair, usual, damaged, measured });
    if (before !== 3) return fail('the table alone no longer lets three in: the control of this scene is gone');
    if (!after.refused?.includes('ledger full') || JSON.stringify(two) !== '[19,19]') return fail(`three real sizes: ${JSON.stringify({ after, two })}`);
    if (JSON.stringify(one) !== '[19]' || JSON.stringify(least) !== '[6]' || !pair.refused) return fail(`small host: ${JSON.stringify({ one, least, pair })}`);
    if (JSON.stringify(usual) !== '[8]' || JSON.stringify(damaged) !== `[${base.slots.gbTsgo.affected}]`) return fail(`sizes: ${JSON.stringify({ usual, damaged })}`);
    if (measured.length !== 1 || measured[0]! < 1.2 || measured[0]! > 2.5) return fail(`real child: ${JSON.stringify(measured)} ${child.stderr.slice(-300)}`);
    return { ok: true };
  },
}];
