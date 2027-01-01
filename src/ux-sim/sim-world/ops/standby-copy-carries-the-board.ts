// The shipped backup script in local mode over a made-up house: does the standby copy hold every file the hand-kept copy of the script holds?
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const NOW = '7.8.9', BEFORE = '7.8.8', OLD = '7.8.7';
/** What the hand-kept copy at the headquarters lists (read 12-29), its board folders filled in. */
const HAND_KEPT = {
  t1: `federation.yaml federation stage-ledger decisions decision-bus hold-ledger crown-directives hitl-log.jsonl commitments msg/inbox msg/diverted release/current-board.json release/current-board.jsonl release/gate-verdict.json release/trust-root.json release/preauth release/${NOW} release/${BEFORE}`.split(' '),
  t2: 'release/landed-but-yellow-cache.json loop-agents loops land-graph land-steward seat-control seat-requests seat-loop resource-ledger op-world org op-context-bus fed-state msg/clear-receipts msg/proxy-acks.jsonl els/hosts.json els/loop-view-tabs.json els/overlays.json els/ui.json'.split(' '),
};
const fileOf = (path: string): string => /\.(?:json|jsonl|yaml)$/u.test(path) ? path : `${path}/row.json`;
const filesIn = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(dir.length + 1)).sort() : [];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STANDBY-COPY-CARRIES-THE-BOARD', title: 'The standby copy knows the current release board and leaves out no file the hand-kept backup script carries',
  run: async ({ universeRoot, recorder }) => {
    const src = join(universeRoot, 'source'), standby = join(universeRoot, 'standby'), mirror = join(universeRoot, 'mirror');
    const put = (path: string, text = '{}'): void => { mkdirSync(dirname(join(src, path)), { recursive: true }); writeFileSync(join(src, path), text); };
    for (const path of [...HAND_KEPT.t1, ...HAND_KEPT.t2]) put(fileOf(path));
    put('release/current-board.json', JSON.stringify({ current: NOW, previous: BEFORE }));
    put(`release/${OLD}/row.json`); put(`release/${NOW}/critpath-prepared/checkout.ts`, 'throwaway');
    mkdirSync(join(universeRoot, 'hq'), { recursive: true });
    // The declaration here is only a file name. A program of the machine the scene runs on must not judge it.
    mkdirSync(join(universeRoot, 'bin'), { recursive: true }); writeFileSync(join(universeRoot, 'bin/eln'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
    const env = { ...process.env, PATH: `${join(universeRoot, 'bin')}:${process.env.PATH}`, HOME: universeRoot, NODE_ENV: 'test', HQ_BACKUP_SUPERVISED: '1', HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_PEER: 'fixture', HQ_BACKUP_GRAPH_FILE: '',
      HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(universeRoot, 'hq'), HQ_BACKUP_WORK: join(universeRoot, 'work'), HQ_BACKUP_LEDGER: join(universeRoot, 'work/LEDGER.tsv'),
      HQ_BACKUP_STANDBY_ROOT: standby, HQ_BACKUP_MIRROR: mirror, HQ_BACKUP_STANDBY_SEAT_STATE: '' };
    const copy = (tier: 't1' | 't2'): { exit: number | null; missing: string[]; files: string[]; said: string } => {
      const run = spawnSync('bash', [join(REPO, 'scripts/hq-survival-backup.sh'), tier], { env: { ...env, HQ_BACKUP_TAG: `try-${tier}` }, encoding: 'utf8', timeout: 60_000 });
      const files = filesIn(join(standby, tier, 'latest/elanous'));
      return { exit: run.status, missing: HAND_KEPT[tier].map(fileOf).filter(f => !files.includes(f)), files, said: run.status === 0 ? '' : `${run.stdout}${run.stderr}`.slice(-400) };
    };
    const large = copy('t2'), small = copy('t1');
    const pointer = join(mirror, 'release/current-board.json');
    const promoted = existsSync(pointer) ? (JSON.parse(readFileSync(pointer, 'utf8')) as { current?: string }).current : 'no board at all';
    const tooMuch = small.files.filter(f => f.includes('critpath-prepared') || f.startsWith(`release/${OLD}/`));
    const boards = [NOW, BEFORE].filter(v => existsSync(join(mirror, `release/${v}/row.json`)));
    const seen = { small: { exit: small.exit, missing: small.missing, said: small.said }, large: { exit: large.exit, missing: large.missing, said: large.said }, tooMuch, promoted, boards };
    recorder.event('standby', seen);
    const want = { small: { exit: 0, missing: [], said: '' }, large: { exit: 0, missing: [], said: '' }, tooMuch: [], promoted: NOW, boards: [NOW, BEFORE] };
    return { ok: JSON.stringify(seen) === JSON.stringify(want), diff: JSON.stringify(seen) };
  },
}];
