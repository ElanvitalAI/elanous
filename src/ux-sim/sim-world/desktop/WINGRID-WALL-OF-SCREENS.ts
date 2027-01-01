import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { registerWinOfficeLookCommands } from '../../../cli/win-office-look-cli.js';
import { lookOffice, type LookDeps } from '../../../land-graph/office-look.js';
import { officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function solidPng(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({ create: { width: 160, height: 90, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();
}

function makeOfficeDeps(root: string, states: Record<string, string>, statusCalls: string[]): OfficeDeps {
  return {
    root,
    base: 'sim-base',
    baseSnapshot: 'sim-base-snapshot',
    policy: officePolicy(),
    lock: () => ({ unlock() {} }),
    freeGb: () => 16,
    prepare: async () => {},
    register: () => {},
    run(args) {
      const [op, target] = args;
      if (op === 'status' && target) {
        statusCalls.push(target);
        const s = states[target];
        if (!s || s === 'unknown') return { status: 1, stdout: '', timedOut: true };
        return { status: 0, stdout: `VM ${target} ${s}` };
      }
      return { status: 1, stdout: '' };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-WALL-OF-SCREENS',
  title: 'Windows office look captures all journaled screens into one grid PNG',
  async run(ctx) {
    const failures: string[] = [];
    const check = (ok: boolean, expected: string, observed: unknown) => {
      if (!ok) failures.push(`expected ${expected}; observed ${JSON.stringify(observed)}`);
    };

    try {
      const root = join(ctx.universeRoot, `wall-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const [screen1, screen2] = await Promise.all([solidPng(34, 197, 94), solidPng(59, 130, 246)]);

      // U1 + C1 + C2: office of 4 (2 running, 1 asleep, 1 no answer) + 2 non-journal VMs
      const id1 = randomUUID(), id2 = randomUUID(), id3 = randomUUID(), id4 = randomUUID();
      const strangerId = randomUUID();
      const members = [
        { name: `${id1}-1`, phase: 'prepared', uuid: id1, part: 'part-a' },
        { name: `${id2}-2`, phase: 'prepared', uuid: id2, part: 'part-b' },
        { name: `${id3}-3`, phase: 'prepared', uuid: id3, part: 'part-c' },
        { name: `${id4}-4`, phase: 'prepared', uuid: id4, part: 'part-d' },
      ];
      writeFileSync(join(root, 'sim-carrier.json'), JSON.stringify({ carrier: 'sim-carrier', base: 'sim-base', members }));

      const states: Record<string, string> = {
        [id1]: 'running',
        [id2]: 'running',
        [id3]: 'suspended',
        [id4]: 'unknown',
        'sim-base': 'running',
        'stranger-vm': 'running',
        [strangerId]: 'running',
      };
      const statusCalls: string[] = [];
      const captureCalls: string[] = [];
      let tick = 0;
      const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++ + ctx.seed));

      const u1Deps: LookDeps = {
        office: makeOfficeDeps(root, states, statusCalls),
        now: clock,
        partOf: name => members.find(m => m.name === name)?.part,
        async capture(target) {
          captureCalls.push(target);
          if (target === id1) return screen1;
          if (target === id2) return screen2;
          throw Error(`unexpected capture for ${target}`);
        },
      };

      const outFile = join(root, 'office-wall.png');
      const program = new Command().exitOverride();
      registerWinOfficeLookCommands(program, async () => u1Deps);
      await program.parseAsync(['win', 'office', 'look', '--carrier', 'sim-carrier', '--out', outFile, '--json'], { from: 'user' });

      check(existsSync(outFile), 'grid PNG file written at --out path', outFile);
      const written = existsSync(outFile) ? readFileSync(outFile) : Buffer.alloc(0);
      check(written.subarray(0, 4).equals(PNG_MAGIC), 'valid PNG header on output file', written.subarray(0, 4).toString('hex'));
      const meta = await sharp(written).metadata();
      check(meta.width === 848 && meta.height === 608, '2x2 grid PNG dimensions 848x608', { width: meta.width, height: meta.height });

      // C2: never query or capture non-journal VMs
      const forbidden = ['sim-base', 'stranger-vm', strangerId];
      check(
        !statusCalls.some(t => forbidden.includes(t)) && !captureCalls.some(t => forbidden.includes(t)),
        'no status or capture calls for non-journal VMs',
        { statusCalls, captureCalls },
      );
      check(
        captureCalls.length === 2 && captureCalls[0] === id1 && captureCalls[1] === id2,
        'sequential capture of only the 2 running journal members',
        captureCalls,
      );

      // Same function gives the single pictures to a page
      const pageResult = await lookOffice('sim-carrier', u1Deps);
      check(pageResult.tiles.length === 4, '4 tiles returned for office of 4', pageResult.tiles.length);
      check(
        pageResult.tiles.every(t => Boolean(t.shortName && t.state && t.part && t.capturedAt)),
        'every tile has shortName, state, part, and capturedAt',
        pageResult.tiles.map(({ png: _png, ...rest }) => rest),
      );
      check(
        Buffer.isBuffer(pageResult.tiles[0]?.png) && Buffer.isBuffer(pageResult.tiles[1]?.png),
        'running members have single picture buffers',
        [pageResult.tiles[0]?.png !== null, pageResult.tiles[1]?.png !== null],
      );
      check(
        pageResult.tiles[2]?.png === null && pageResult.tiles[2]?.reason === 'suspended',
        'sleeping member has null png and reason suspended',
        { png: pageResult.tiles[2]?.png, reason: pageResult.tiles[2]?.reason },
      );
      check(
        pageResult.tiles[3]?.png === null && pageResult.tiles[3]?.reason === 'no answer from PC',
        'unresponsive member has null png and reason no answer from PC',
        { png: pageResult.tiles[3]?.png, reason: pageResult.tiles[3]?.reason },
      );

      // E1: one member hangs while its picture is taken; next member still captured
      const e1Root = join(ctx.universeRoot, `hang-${ctx.seed}`);
      mkdirSync(e1Root, { recursive: true });
      const hangId = randomUUID(), okId = randomUUID();
      writeFileSync(join(e1Root, 'sim-carrier.json'), JSON.stringify({
        carrier: 'sim-carrier',
        base: 'sim-base',
        members: [
          { name: `${hangId}-1`, phase: 'prepared', uuid: hangId },
          { name: `${okId}-2`, phase: 'prepared', uuid: okId },
        ],
      }));
      const e1Captures: string[] = [];
      const e1Result = await lookOffice('sim-carrier', {
        office: makeOfficeDeps(e1Root, { [hangId]: 'running', [okId]: 'running' }, []),
        captureTimeoutMs: 40,
        now: clock,
        async capture(target) {
          e1Captures.push(target);
          if (target === hangId) return new Promise<Buffer>(() => {});
          return screen1;
        },
      });
      check(
        e1Result.tiles[0]?.png === null && e1Result.tiles[0]?.reason === 'capture timed out',
        'hanging member times out with capture timed out',
        { png: e1Result.tiles[0]?.png, reason: e1Result.tiles[0]?.reason },
      );
      check(
        Buffer.isBuffer(e1Result.tiles[1]?.png) && e1Captures.length === 2,
        'member after hanging member is still captured',
        { secondCaptured: e1Result.tiles[1]?.png !== null, e1Captures },
      );

      // E2: all members sleep
      const e2Root = join(ctx.universeRoot, `sleep-${ctx.seed}`);
      mkdirSync(e2Root, { recursive: true });
      const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID();
      writeFileSync(join(e2Root, 'sim-carrier.json'), JSON.stringify({
        carrier: 'sim-carrier',
        base: 'sim-base',
        members: [
          { name: `${s1}-1`, phase: 'prepared', uuid: s1 },
          { name: `${s2}-2`, phase: 'prepared', uuid: s2 },
          { name: `${s3}-3`, phase: 'prepared', uuid: s3 },
        ],
      }));
      let e2CaptureCount = 0;
      const e2Result = await lookOffice('sim-carrier', {
        office: makeOfficeDeps(e2Root, { [s1]: 'suspended', [s2]: 'stopped', [s3]: 'paused' }, []),
        now: clock,
        async capture() { e2CaptureCount++; return screen1; },
      });
      check(e2CaptureCount === 0, 'zero captures when all members sleep', e2CaptureCount);
      check(
        e2Result.gridPng.subarray(0, 4).equals(PNG_MAGIC) &&
        e2Result.tiles.every(t => t.png === null && ['suspended', 'stopped', 'paused'].includes(t.reason ?? '')),
        'all sleeping members produce grey tiles with sleep reasons',
        e2Result.tiles.map(t => ({ state: t.state, reason: t.reason, hasPng: t.png !== null })),
      );

      ctx.recorder.event('win-office.look', {
        seed: ctx.seed,
        u1Tiles: pageResult.tiles.length,
        e1TimedOut: e1Result.tiles[0]?.reason,
        e2Count: e2Result.tiles.length,
      });

      return failures.length ? simWorldFailure('office-look', failures.join('; ')) : { ok: true };
    } catch (error) {
      return simWorldFailure('office-look', `expected scenario completion without error; observed ${String(error)}`);
    }
  },
}];
