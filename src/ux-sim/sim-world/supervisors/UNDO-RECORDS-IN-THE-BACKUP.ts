import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { universe } from '../../../../scripts/hq-backup-chain.test-fixture.js';
import { loadGuardianBackupPlan } from '../../../../scripts/hq-survival-backup-graph.js';
import { assessRow, type Measurement } from '../../../kit/undo-records/assessment.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import { readUndoStore, writeUndoStore } from '../../../kit/undo-records/store.js';
import type { SimWorldScenario } from '../types.js';

const id = 'UNDO-RECORDS-IN-THE-BACKUP';
const files = (root: string): string[] => !existsSync(root) ? [] : readdirSync(root, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(root, e.name)) : e.isFile() ? [join(root, e.name)] : []);
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Undo records and their key survive the encrypted backup only', async run(ctx) {
  const root = join(ctx.universeRoot, `undo-backup-${ctx.seed}`);
  const failures: string[] = [];
  const check = (row: string, label: string, observed: unknown, expected: unknown) => { if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${row}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
  try {
    const u = universe(root), target = join(root, 'restore'), key = join(u.src, 'undo-records/seal.key');
    const run = (...a: string[]) => {
      const r = Bun.spawnSync(['bun', join(import.meta.dir, '../../../../scripts/hq-backup-chain.ts'), ...a], { env: u.env });
      const raw = Buffer.concat([r.stdout, r.stderr]);
      return { code: r.exitCode, out: raw.toString(), raw };
    };
    const hashes = { sceneFiles: { scene: 'one' }, productFiles: { product: 'one' } };
    const row = { cell: 'TEST', id: 'C1', textHash: 'rowhash', scene: 'test/scene', parts: [{ text: 'part' }] };
    const record: Measurement = { cell: 'TEST', row: 'C1', part: 'part', rowHash: row.textHash, scene: row.scene, ...hashes, commit: 'commit', patch: 'patch', firstRedLine: 'expected fixed, observed broken', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'test', time: '2026-01-01' };
    writeUndoStore(u.src, [{ cell: row.cell, row: row.id, textHash: row.textHash, scene: row.scene, parts: row.parts, at: record.time }], [record]);
    const secret = readFileSync(key);
    const bin = join(root, 'bin'), args = join(root, 'age-args'); mkdirSync(bin);
    writeFileSync(join(bin, 'age'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${args}'\nif [ "$FAIL_BOX" = 1 ] && [ "$1" = '-R' ]; then exit 1; fi\nexec /usr/bin/age "$@"\n`, { mode: 0o755 });
    u.env.PATH = `${bin}:${process.env.PATH}`;
    writeFileSync(join(u.src, 'undo-records/.seal-creation'), secret, { mode: 0o600 });
    const full = run('full');
    check('C1', 'full link exit', full.code, 0);
    const latest = JSON.parse(readFileSync(join(u.dest, 'LATEST.json'), 'utf8'));
    const manifest = (kind: string, link: string) => JSON.parse(readFileSync(join(u.dest, kind, link, 'MANIFEST.json'), 'utf8'));
    const fm = manifest('full', latest.full);
    check('C1', 'undo ledger in link', fm.ledgers.some((x: { path: string, present: boolean }) => x.path === 'undo-records' && x.present), true);
    check('C1', 'boxed key missing list', fm.missing_boxed_files, []);
    const stage = join(root, 'work/stage');
    for (const name of ['records.jsonl', 'rows.jsonl']) check('C1', `${name} in stage`, existsSync(join(stage, 'elanous/undo-records', name)), true);
    const warmGraph = join(import.meta.dir, '../../../../graphs/policies/hq-survival-backup.yaml');
    check('E1', 'warm mirror excludes undo-records', readFileSync(warmGraph, 'utf8').includes('undo-records'), false);
    const warmTargets = loadGuardianBackupPlan({ graphFile: warmGraph }).targets;
    check('E1', 'warm mirror has no key or ancestor target', warmTargets.some(t => {
      const path = t.path.replace(/^\.\//, '').replace(/\/+$/, '');
      return path === '' || path === '.' || path === 'undo-records' || 'undo-records/seal.key'.startsWith(`${path}/`) || path.startsWith('undo-records/');
    }), false);
    check('U1', 'stage files containing key bytes', files(stage).filter(f => readFileSync(f).includes(secret)), []);
    check('E1', 'link output contains key bytes', Buffer.from(full.out).includes(secret), false);
    check('E1', 'successful command arguments contain no key bytes', readFileSync(args).includes(secret), false);
    const representations = [secret, Buffer.from(secret.toString('hex')), Buffer.from(secret.toString('base64'))];
    const containsKey = (bytes: Buffer) => representations.some(value => bytes.includes(value));
    check('E1', 'raw link output contains no key or encoding', containsKey(full.raw), false);
    check('E1', 'command arguments contain no key or encoding', containsKey(readFileSync(args)), false);
    check('E1', 'transient creation key not staged', existsSync(join(stage, 'elanous/undo-records/.seal-creation')), false);
    // Expose a too-permissive creation mode instead of letting the inherited umask hide it.
    const previousUmask = process.umask(0);
    let restore: ReturnType<typeof u.run>;
    try { restore = run('restore', '--target', target, '--identity-file', u.id, '--tail', 'none'); }
    finally { process.umask(previousUmask); }
    check('U1', 'shipped restore exit', restore.code, 0);
    const store = readUndoStore(target);
    check('U1', 'full and restore judge accepts record', assessRow(row, hashes, sealedOnly(target, store.records).records).proven, true);
    for (const name of ['records.jsonl', 'rows.jsonl']) check('C1', `${name} restored exactly`, readFileSync(join(target, 'undo-records', name), 'utf8'), readFileSync(join(u.src, 'undo-records', name), 'utf8'));
    const restoredKey = join(target, 'undo-records/seal.key');
    check('C1', 'key restored exactly', existsSync(restoredKey) && readFileSync(restoredKey).equals(secret), true);
    check('C1', 'restored key permissions', existsSync(restoredKey) ? statSync(restoredKey).mode & 0o777 : null, 0o600);
    check('C1', 'judge accepts restored record', assessRow(row, hashes, sealedOnly(target, store.records).records).proven, true);
    const boxes = files(join(stage, 'boxed'));
    check('C1', 'one encrypted key box', boxes.length, 1);
    const before = boxes.length ? readFileSync(boxes[0]!) : Buffer.alloc(0);
    const unchanged = run('incr');
    check('C1', 'unchanged incremental exit', unchanged.code, 0);
    check('C1', 'unchanged key box bytes', boxes.length ? readFileSync(boxes[0]!).equals(before) : false, true);
    const rotated = Buffer.from(secret); rotated[0] ^= 1;
    writeFileSync(key, rotated, { mode: 0o600 });
    const changed = run('incr');
    check('C1', 'changed key incremental exit', changed.code, 0);
    check('C1', 'changed key produces a new box', boxes.length ? readFileSync(boxes[0]!).equals(before) : true, false);
    const rotatedTarget = join(root, 'rotated-restore');
    const rotatedRestore = run('restore', '--target', rotatedTarget, '--identity-file', u.id, '--tail', 'none');
    check('C1', 'changed key restore exit', rotatedRestore.code, 0);
    const rotatedKey = join(rotatedTarget, 'undo-records/seal.key');
    check('C1', 'changed key restored exactly', existsSync(rotatedKey) && readFileSync(rotatedKey).equals(rotated), true);
    rmSync(key);
    const absent = run('incr');
    check('E1', 'missing key link exit', absent.code, 0);
    let l = JSON.parse(readFileSync(join(u.dest, 'LATEST.json'), 'utf8'));
    check('E1', 'missing key named in manifest', manifest('incr', l.incr.at(-1)).missing_boxed_files, ['undo-records/seal.key']);
    writeFileSync(key, secret, { mode: 0o600 });
    u.env.FAIL_BOX = '1';
    const failed = run('incr');
    check('E1', 'encryption failure link exit', failed.code, 0);
    l = JSON.parse(readFileSync(join(u.dest, 'LATEST.json'), 'utf8'));
    check('E1', 'failed encryption named in manifest', manifest('incr', l.incr.at(-1)).missing_boxed_files, ['undo-records/seal.key']);
    check('E1', 'command arguments contain no key bytes', readFileSync(args).includes(secret), false);
    check('E1', 'failure output contains no key bytes', Buffer.from(failed.out).includes(secret), false);
    check('E1', 'raw failure output contains no key or encoding', containsKey(failed.raw), false);
    check('E1', 'all command arguments contain no key or encoding', containsKey(readFileSync(args)), false);
    check('E1', 'failure stage contains no key bytes', files(stage).filter(f => readFileSync(f).includes(secret)), []);
    ctx.recorder.event('undo.backup', { failures: failures.length });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } catch (e) { return { ok: false, diff: failures[0] ?? `scene: expected all cases to run, observed ${String(e).replaceAll('\n', ' ')}` }; }
  finally { rmSync(root, { recursive: true, force: true }); }
} }];
