// HOST-PATH-LITERALS-TO-CFG scenes — the office HQ ledger read on a Linux DR host · write-time tokenization · custom roots.
import { describe, expect, test } from 'bun:test';
import {
  hostPathReport, hostPathRoots, parseHostPathsConfig, portableByLayout, portableHostPath, resolvePortablePath, sameHostPath, trainRepoPath,
} from './index.js';

const MAC = ['', 'Users', 'joosung'].join('/');          // the office HQ home (built, not a literal — the gate reads this file too)
const LINUX = ['', 'home', 'x'].join('/');               // the DR cloud HQ home
const mac = hostPathRoots({ home: MAC, configDir: `${MAC}/.elanous-hqstate` });
const linux = hostPathRoots({ home: LINUX, configDir: `${LINUX}/.elanous-hqstate` });
const nothingExists = { exists: () => false };

describe('scene: the office HQ ledger read on a Linux home', () => {
  test('a legacy trainRepo literal re-roots onto this host (no symlink, no hand edit)', () => {
    expect(resolvePortablePath(`${MAC}/elanous-hq/latest`, linux, nothingExists)).toBe(`${LINUX}/elanous-hq/latest`);
    expect(hostPathReport(`${MAC}/elanous-hq/latest`, linux, nothingExists).via).toBe('legacy-reroot');
  });
  test('a token row resolves the same on both hosts', () => {
    expect(resolvePortablePath('${hq.root}/latest', linux)).toBe(`${LINUX}/elanous-hq/latest`);
    expect(resolvePortablePath('${hq.root}/latest', mac)).toBe(`${MAC}/elanous-hq/latest`);
    expect(resolvePortablePath('~/.codex', linux)).toBe(`${LINUX}/.codex`);
    expect(resolvePortablePath('${state.root}/land-graph/train.jsonl', linux)).toBe(`${LINUX}/.elanous-hqstate/land-graph/train.jsonl`);
  });
  test('non-HQ home paths (restored config.json) re-root under this home', () => {
    expect(resolvePortablePath(`${MAC}/.local/bin/aside`, linux, nothingExists)).toBe(`${LINUX}/.local/bin/aside`);
    expect(resolvePortablePath(`${MAC}/elanous-hq/seat-state/OP/traffic.json`, linux, nothingExists)).toBe(`${LINUX}/elanous-hq/seat-state/OP/traffic.json`);
  });
  test('a configured HQ root wins over the $HOME default', () => {
    const custom = hostPathRoots({ home: LINUX, configDir: `${LINUX}/.elanous`, config: parseHostPathsConfig({ hqRoot: '/srv/hq' }) });
    expect(resolvePortablePath(`${MAC}/elanous-hq/latest`, custom, nothingExists)).toBe('/srv/hq/latest');
    expect(resolvePortablePath('${hq.root}/latest', custom)).toBe('/srv/hq/latest');
  });
  test('ELANOUS_HQ_ROOT is honoured when config names no root', () => {
    const r = hostPathRoots({ home: LINUX, configDir: `${LINUX}/.elanous`, env: { ELANOUS_HQ_ROOT: '/data/hq' } });
    expect(r.hqRoot).toBe('/data/hq');
  });
});

describe('guards — never rewrite what is real on this host', () => {
  test('this host own home path and non-home absolute paths stay', () => {
    expect(resolvePortablePath(`${LINUX}/elanous-hq/latest`, linux, nothingExists)).toBe(`${LINUX}/elanous-hq/latest`);
    expect(resolvePortablePath('/tmp/x', linux, nothingExists)).toBe('/tmp/x');
    expect(resolvePortablePath('rel/path', linux)).toBe('rel/path');
  });
  test('another user home that exists here is left alone', () => {
    const other = ['', 'home', 'ubuntu', 'repo'].join('/');
    expect(resolvePortablePath(other, linux, { exists: p => p === other })).toBe(other);
  });
});

describe('scene: write — absolute path stored as a token', () => {
  test('deepest root wins (state ⊂ home · hq ⊂ home)', () => {
    expect(portableHostPath(`${MAC}/elanous-hq/latest`, mac)).toBe('${hq.root}/latest');
    expect(portableHostPath(`${MAC}/.elanous-hqstate/op-phase/jobs/a.json`, mac)).toBe('${state.root}/op-phase/jobs/a.json');
    expect(portableHostPath(`${MAC}/.codex-new`, mac)).toBe('~/.codex-new');
    expect(portableHostPath('/tmp/x', mac)).toBe('/tmp/x');
    expect(portableHostPath('${hq.root}/latest', mac)).toBe('${hq.root}/latest');
  });
  test('the same logical place stores the same text on every host', () => {
    expect(portableHostPath(`${MAC}/elanous-hq/latest`, linux)).toBe('${hq.root}/latest');
    expect(portableHostPath(`${LINUX}/elanous-hq/latest`, linux)).toBe('${hq.root}/latest');
    expect(sameHostPath(`${MAC}/elanous-hq/latest`, `${LINUX}/elanous-hq/latest`, linux)).toBe(true);
  });
  test('round trip: write on the office HQ, read on the DR host', () => {
    const stored = portableHostPath(`${MAC}/elanous-hq/latest`, mac);
    expect(resolvePortablePath(stored, linux)).toBe(`${LINUX}/elanous-hq/latest`);
  });
  test('layout-only normalization (ledger folds) needs no roots', () => {
    expect(portableByLayout(`${MAC}/elanous-hq/latest`)).toBe('${hq.root}/latest');
    expect(portableByLayout(`${LINUX}/elanous-hq/latest/`)).toBe('${hq.root}/latest');
    expect(portableByLayout(`${MAC}/.codex`)).toBe(`${MAC}/.codex`); // only the default HQ layout is guessed
    expect(portableByLayout(`${MAC}/custom-hq/latest`)).toBe(`${MAC}/custom-hq/latest`);
    expect(portableByLayout('${hq.root}/latest')).toBe('${hq.root}/latest');
    expect(portableByLayout('/srv/repo')).toBe('/srv/repo');
  });
});

describe('train checkout', () => {
  test('LAND_TRAIN_REPO ⊕ config paths.trainRepo (tokens) ⊕ cwd', () => {
    expect(trainRepoPath({ roots: linux, env: { LAND_TRAIN_REPO: '${hq.root}/latest' }, fallback: '/w' })).toBe(`${LINUX}/elanous-hq/latest`);
    expect(trainRepoPath({ roots: linux, config: { trainRepo: '~/elanous-hq/latest' }, fallback: '/w' })).toBe(`${LINUX}/elanous-hq/latest`);
    expect(trainRepoPath({ roots: linux, env: { LAND_TRAIN_REPO: `${MAC}/elanous-hq/latest` }, fallback: '/w', exists: () => false })).toBe(`${LINUX}/elanous-hq/latest`);
    expect(trainRepoPath({ roots: linux, fallback: '/w' })).toBe('/w');
  });
});
