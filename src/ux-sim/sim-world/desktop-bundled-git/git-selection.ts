// GIT-SELECTION — System Git wins and app-local Git is the safe fallback without installation.
import { isDeepStrictEqual } from 'node:util';
import { resolveGitExecutable } from '../../../self-implement/git-executable.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

interface MatrixEntry {
  readonly id: string;
  readonly platform: NodeJS.Platform;
  readonly pathEnv: string;
  readonly executables: readonly string[];
  readonly extraExists?: readonly string[];
  readonly appRoot: string;
  readonly resourcesPath?: string;
  readonly expected: {
    readonly available: boolean;
    readonly source: 'system' | 'bundled' | 'unavailable';
    readonly executable: string | null;
    readonly skippedAppleCltShim: boolean;
  };
}

const FIXTURE_MATRIX: readonly MatrixEntry[] = [
  {
    id: 'win32-system',
    platform: 'win32',
    pathEnv: 'C:\\Program Files\\Git\\cmd;C:\\Windows\\System32',
    executables: ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe'],
    appRoot: 'C:\\App\\Elanous',
    expected: { available: true, source: 'system', executable: 'C:\\Program Files\\Git\\cmd\\git.exe', skippedAppleCltShim: false },
  },
  {
    id: 'win32-bundled-mingit',
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32',
    executables: ['C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe'],
    appRoot: 'C:\\App\\Elanous',
    expected: { available: true, source: 'bundled', executable: 'C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe', skippedAppleCltShim: false },
  },
  {
    id: 'win32-unavailable',
    platform: 'win32',
    pathEnv: 'C:\\Windows\\System32',
    executables: [],
    appRoot: 'C:\\App\\Elanous',
    expected: { available: false, source: 'unavailable', executable: null, skippedAppleCltShim: false },
  },
  {
    id: 'darwin-system-clt-backed',
    platform: 'darwin',
    pathEnv: '/usr/bin:/bin',
    executables: ['/usr/bin/git', '/Applications/Elanous.app/Contents/Resources/git/bin/git'],
    extraExists: ['/Library/Developer/CommandLineTools/usr/bin/git'],
    appRoot: '/Applications/Elanous.app/Contents',
    resourcesPath: '/Applications/Elanous.app/Contents/Resources',
    expected: { available: true, source: 'system', executable: '/usr/bin/git', skippedAppleCltShim: false },
  },
  {
    id: 'darwin-clt-shim-falls-back-to-bundled',
    platform: 'darwin',
    pathEnv: '/usr/bin:/bin',
    executables: ['/usr/bin/git', '/Applications/Elanous.app/Contents/Resources/git/bin/git'],
    appRoot: '/Applications/Elanous.app/Contents',
    resourcesPath: '/Applications/Elanous.app/Contents/Resources',
    expected: {
      available: true,
      source: 'bundled',
      executable: '/Applications/Elanous.app/Contents/Resources/git/bin/git',
      skippedAppleCltShim: true,
    },
  },
  {
    id: 'darwin-clt-shim-unavailable',
    platform: 'darwin',
    pathEnv: '/usr/bin:/bin',
    executables: ['/usr/bin/git'],
    appRoot: '/Applications/Elanous.app/Contents',
    resourcesPath: '/Applications/Elanous.app/Contents/Resources',
    expected: { available: false, source: 'unavailable', executable: null, skippedAppleCltShim: true },
  },
  {
    id: 'linux-system',
    platform: 'linux',
    pathEnv: '/usr/local/bin:/usr/bin',
    executables: ['/usr/bin/git', '/opt/elanous/resources/git/bin/git'],
    appRoot: '/opt/elanous',
    expected: { available: true, source: 'system', executable: '/usr/bin/git', skippedAppleCltShim: false },
  },
  {
    id: 'linux-bundled',
    platform: 'linux',
    pathEnv: '/usr/local/bin:/usr/bin',
    executables: ['/opt/elanous/resources/git/bin/git'],
    appRoot: '/opt/elanous',
    expected: { available: true, source: 'bundled', executable: '/opt/elanous/resources/git/bin/git', skippedAppleCltShim: false },
  },
  {
    id: 'linux-unavailable',
    platform: 'linux',
    pathEnv: '/usr/local/bin:/usr/bin',
    executables: [],
    appRoot: '/opt/elanous',
    expected: { available: false, source: 'unavailable', executable: null, skippedAppleCltShim: false },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-SELECTION',
    title: 'System Git wins and app-local Git is the safe fallback without installation',
    async run(ctx) {
      const beforeProcessPath = process.env.PATH;
      const observations: Record<string, unknown> = {};
      const expectedMap: Record<string, unknown> = {};

      for (const entry of FIXTURE_MATRIX) {
        const execSet = new Set(entry.executables);
        const existsSet = new Set([...entry.executables, ...(entry.extraExists ?? [])]);
        const env = { PATH: entry.pathEnv };

        const result = resolveGitExecutable({
          platform: entry.platform,
          env,
          appRoot: entry.appRoot,
          resourcesPath: entry.resourcesPath,
          isExecutable: (p) => execSet.has(p),
          pathExists: (p) => existsSet.has(p),
        });

        observations[entry.id] = {
          available: result.available,
          source: result.source,
          executable: result.executable,
          skippedAppleCltShim: result.skipped.some((s) => s.reason === 'apple-clt-shim'),
          pathUnchanged: env.PATH === entry.pathEnv && process.env.PATH === beforeProcessPath,
        };
        expectedMap[entry.id] = {
          ...entry.expected,
          pathUnchanged: true,
        };
      }

      ctx.recorder.event('desktop-bundled-git.selection', observations);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: FIXTURE_MATRIX.length,
        completed: FIXTURE_MATRIX.length,
        hints: 0,
        tasks: FIXTURE_MATRIX.length,
        timeMs: 30,
      });

      const ok = isDeepStrictEqual(observations, expectedMap);
      return ok
        ? { ok: true, reason: `git-selection matrix passed (${FIXTURE_MATRIX.length} OS cases)` }
        : {
            ok: false,
            diff: JSON.stringify({ expected: expectedMap, actual: observations }),
            reason: 'git-selection matrix mismatch',
          };
    },
  },
];
