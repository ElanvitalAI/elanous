import { Command } from 'commander';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerStageSlotsCommand } from '../../../cli/stage-slots-command.js';
import { liveStageSlotsOverrides, liveStageSlotsPolicy, stageSlotsOverridePath } from '../../../kit/stage-slots/live.js';
import { HiggsfieldAuth } from '../../../kit/higgsfield/auth.js';
import { HiggsfieldClient } from '../../../kit/higgsfield/client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-STAGE-SLOTS-2',
  title: 'Stage policy replacement and video integrity',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'core-findings-'));
    try {
      let now = new Date('2026-12-18T00:00:00Z');
      const record = async (floor: number, until: string) => {
        const cli = new Command('pipeline');
        registerStageSlotsCommand(cli, { env: { NODE_ENV: 'test', ELANOUS_SEAT: 'OP' }, now: () => now, report: () => {} });
        await cli.parseAsync(['stage-slots', '--state-root', root, 'override', 'release', '--why', 'test decision', '--until', until, '--floor', String(floor)], { from: 'user' });
      };
      await record(2, '2h');
      now = new Date('2026-12-18T00:01:00Z');
      await record(4, '1m');
      const policy = liveStageSlotsPolicy(undefined, { stateRoot: root });
      const lowered = { ...policy, stages: { ...policy.stages, release: { ...policy.stages.release!, ceiling: 3 } } };
      const before = liveStageSlotsOverrides(lowered, root, new Date('2026-12-18T00:01:30Z'), {}).stages.release!.floor;
      const after = liveStageSlotsOverrides(lowered, root, new Date('2026-12-18T00:02:00Z'), {}).stages.release!.floor;
      // Pre-migration ledger: decisions entered through the shipped command,
      // stored in the format used before admission ceilings were introduced.
      const path = stageSlotsOverridePath(root);
      const legacy = readFileSync(path, 'utf8').trim().split('\n').map(line => {
        const row = JSON.parse(line); delete row.admittedCeiling; return JSON.stringify(row);
      }).join('\n') + '\n';
      writeFileSync(path, legacy);
      const legacyBefore = liveStageSlotsOverrides(lowered, root, new Date('2026-12-18T00:01:30Z'), {}).stages.release!.floor;
      const legacyAfter = liveStageSlotsOverrides(lowered, root, new Date('2026-12-18T00:02:00Z'), {}).stages.release!.floor;
      ctx.recorder.event('stage-slots', { expected: [3, 1, 1, 1], observed: [before, after, legacyBefore, legacyAfter] });

      const fixture = readFileSync(new URL('../desktop/fixtures/higgsfield.mp4', import.meta.url));
      const box = (type: string, data: Buffer) => { const header = Buffer.alloc(8); header.writeUInt32BE(data.length + 8); header.write(type, 4); return Buffer.concat([header, data]); };
      const handler = Buffer.alloc(12); handler.write('vide', 8);
      const fake = Buffer.concat([fixture.subarray(0, 28), box('moov', box('trak', box('mdia', box('hdlr', handler)))), box('mdat', Buffer.from([1]))]);
      let media = fixture;
      const auth = new HiggsfieldAuth({ keyStore: { get: async () => 'fixture-key', set: async () => {} } });
      auth.session = async (fn: any) => fn({ submit: async () => ({ status: 'completed', video: { url: 'https://fixture.invalid/video' } }), download: async () => new Response(media), containsSecret: () => false });
      const client = new HiggsfieldClient(auth, root);
      const run = () => client.imageToVideo({ image: 'https://fixture.invalid/input.png', prompt: 'test' });
      const playable = await run();
      media = fixture.subarray(0, Math.floor(fixture.length * 0.75)); const truncated = await run();
      media = fixture.subarray(0, 28); const ftyp = await run();
      media = fake; const incomplete = await run();
      const observed = [playable.ok ? playable.format : playable.reason, truncated.ok ? truncated.format : truncated.reason, ftyp.ok ? ftyp.format : ftyp.reason, incomplete.ok ? incomplete.format : incomplete.reason];
      ctx.recorder.event('video', { expected: ['mp4', 'invalid-result', 'invalid-result', 'invalid-result'], observed });
      const ok = before === 3 && after === 1 && legacyBefore === 1 && legacyAfter === 1 && JSON.stringify(observed) === JSON.stringify(['mp4', 'invalid-result', 'invalid-result', 'invalid-result']) && readdirSync(root).filter(f => f.endsWith('.mp4')).length === 1;
      return ok ? { ok: true } : simWorldFailure(`stage ${before},${after},legacy ${legacyBefore},${legacyAfter}; video ${observed.join(',')}`, 'core findings');
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
