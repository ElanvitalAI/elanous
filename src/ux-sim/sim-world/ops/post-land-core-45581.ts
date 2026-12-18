import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { observe } from '../../../../apps/desktop/src/win-nodistro-sim.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-45581',
  title: 'Windows first run distinguishes failed WSL listings from missing distributions',
  async run(ctx) {
    const installed = { services: { WslService: 0 }, versionCode: 0, versionText: 'WSL version: 2.0' };
    const idle = { kind: 'down', modes: [], elevations: [] };
    const user = { kind: 'wsl-no-distro', kitMode: 'user', modes: ['user'], elevations: [false] };
    type Expected = { kind: string; kitMode?: string; modes: string[]; elevations: boolean[] };
    const cases: [string, Parameters<typeof observe>[0], Expected][] = [];
    for (const listCode of [-1, 4294967295]) {
      cases.push([`localized-${listCode}`, {
        ...installed, listCode, listText: 'Linux용 Windows 하위 시스템에 설치된 배포가 없습니다.', registryState: 'empty',
      }, user]);
      for (const registryState of ['unknown', 'nonempty'] as const) {
        cases.push([`${registryState}-${listCode}`, { ...installed, listCode, listText: '일반 오류', registryState }, idle]);
      }
      cases.push([`unsupported-${listCode}`, {
        services: { LxssManager: 0 }, listCode, listText: '  NAME   STATE   VERSION\r\n* Ubuntu   Stopped   2\r\n',
        versionCode: 1, versionText: 'Invalid command line option: --version', registryState: 'empty',
      }, idle]);
    }
    cases.push(['missing', {
      services: { WslService: 1060, LxssManager: 1060 }, storeExe: false,
      listCode: 1, listText: '', versionCode: 1, versionText: '',
    }, { kind: 'wsl-missing', kitMode: 'elevate', modes: ['elevate'], elevations: [true] }]);

    for (const [name, fixture, expected] of cases) {
      const actual = await observe(fixture, join(ctx.universeRoot, name));
      ctx.recorder.event('windows.first_run', { name, ...actual });
      if (actual.kind !== expected.kind || actual.kitMode !== expected.kitMode ||
          !isDeepStrictEqual(actual.modes, expected.modes) || !isDeepStrictEqual(actual.elevations, expected.elevations)) {
        return { ok: false, reason: `Unexpected Windows setup for ${name}`, diff: JSON.stringify({ expected, actual }) };
      }
    }
    return { ok: true };
  },
}];
