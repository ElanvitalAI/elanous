import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import type { Latest, Manifest } from './hq-backup-chain';

const REPO = join(import.meta.dir, '..');
const policyText = fs.readFileSync(join(REPO, 'graphs/policies/hq-backup-chain.yaml'), 'utf8');

export const haveTools = ['sqlite3', 'rsync', 'tar', 'zstd', 'age', 'age-keygen', 'shasum'].every((t) => Bun.spawnSync(['which', t]).exitCode === 0);
export function universe(root = fs.mkdtempSync(join(os.tmpdir(), 'hq-chain-'))) {
  const src = join(root, 'state'); const hq = join(root, 'hq'); const dest = join(root, 'dest');
  for (const d of ['msg', 'decisions', 'backup-key']) fs.mkdirSync(join(src, d), { recursive: true });
  fs.mkdirSync(join(hq, 'seat-state', 'OP'), { recursive: true });
  const id = join(root, 'id');
  Bun.spawnSync(['age-keygen', '-o', id], { stderr: 'ignore' });
  fs.writeFileSync(join(src, 'backup-key/hq-backup.age.pub'), Bun.spawnSync(['age-keygen', '-y', id]).stdout.toString());
  const sql = (s: string) => Bun.spawnSync(['sqlite3', join(src, 'msg/messages.db'), s]);
  sql("create table msg_messages(id integer primary key, body text, created_at text); insert into msg_messages(body, created_at) values ('a','2026-12-13T01:00:00Z');");
  fs.writeFileSync(join(src, 'decisions/d.jsonl'), JSON.stringify({ ts: '2026-12-13T01:00:00Z', id: 'd1' }) + '\n');
  fs.writeFileSync(join(src, 'decisions/gone.jsonl'), '{}\n');
  fs.writeFileSync(join(src, 'decisions/x-secret.json'), '{"v":"never"}');
  fs.writeFileSync(join(hq, 'seat-state/OP/note.md'), 'n1');
  const graph = join(root, 'graph.yaml');
  fs.writeFileSync(graph, 'version: 1\nentries:\n  - { host: standby, path: msg/messages.db, tags: [backup, t1, sqlite] }\n  - { host: standby, path: decisions, tags: [backup, t1, path] }\n');
  const pol = join(root, 'policy.yaml');
  fs.writeFileSync(pol, policyText.replace(/memory_dirs:[\s\S]*?(\n  exclude_globs:)/, 'memory_dirs: []$1').replace('host_facts: true', 'host_facts: false'));   // the real host stays out of a test universe
  const env: Record<string, string | undefined> = { ...process.env, HQ_CHAIN_SRC: src, HQ_CHAIN_HQ: hq, HQ_CHAIN_WORK: join(root, 'work'), HQ_CHAIN_POLICY: pol, HQ_CHAIN_GRAPH: graph, HQ_CHAIN_LEDGER: join(root, 'L.tsv'), HQ_CHAIN_DEST: `local:${dest}`, HQ_CHAIN_NO_ALERT: '1' };
  const run = (...a: string[]) => { const r = Bun.spawnSync(['bun', join(REPO, 'scripts/hq-backup-chain.ts'), ...a], { env }); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };
  const last = (out: string) => JSON.parse(out.trim().split('\n').pop()!);
  return { root, src, hq, dest, id, sql, env, run, last };
}

/** Exercise the real backup and restore CLI; only the secondary's cp transport is fault-injected. */
export function proveBackupRecovery(root?: string, observed?: (event: string, data: Record<string, unknown>) => void) {
  const u = universe(root);
  const { src, hq, dest, id, sql, env, run, last } = u;
  const copy = dest + '-copy';
  const isolatedHome = join(u.root, 'home');
  const memory = join(isolatedHome, 'notes/memory');
  env.HOME = isolatedHome;
  const policy = env.HQ_CHAIN_POLICY!;
  fs.writeFileSync(policy, fs.readFileSync(policy, 'utf8').replace('memory_dirs: []', 'memory_dirs: [notes/memory]'));
  const bin = join(u.root, 'bin');
  const mode = join(u.root, 'copy-mode');
  const transfers = join(u.root, 'transfers');
  fs.mkdirSync(bin);
  const realCp = Bun.spawnSync(['which', 'cp']).stdout.toString().trim();
  fs.writeFileSync(join(bin, 'cp'), `#!/bin/sh
case "$2" in
  "$PROOF_COPY"/incr/*)
    echo "${'$'}{2#"$PROOF_COPY/"}" >> "$PROOF_TRANSFERS"
    case "$(cat "$PROOF_MODE"):$2" in
      manifest:*/MANIFEST.json) exit 1 ;;
      archive:*/bundle.tar.zst.age) exit 0 ;;
    esac ;;
esac
exec "${realCp}" "$@"
`, { mode: 0o755 });
  Object.assign(env, { HQ_CHAIN_DEST: `local:${dest},local:${copy}@chain`, PATH: `${bin}:${process.env.PATH}`,
    PROOF_COPY: copy, PROOF_TRANSFERS: transfers, PROOF_MODE: mode });
  const pointer = (dir: string): Latest => JSON.parse(fs.readFileSync(join(dir, 'LATEST.json'), 'utf8'));
  const destinations = (m: Manifest) => join(dest, m.kind, m.id);
  const expectWrite = (kind: 'full' | 'incr' | 'tail') => {
    const r = run(kind);
    strictEqual(r.code, 0, r.out);
    match(r.out, new RegExp(`${kind} OK`));
  };
  try {
    fs.mkdirSync(join(hq, 'pub'));
    fs.writeFileSync(join(hq, 'pub/data'), 'old HQ file');
    fs.mkdirSync(memory, { recursive: true });
    fs.writeFileSync(join(memory, 'note.md'), 'old memory file');
    expectWrite('full');
    const fullId = pointer(dest).full!;
    fs.rmSync(join(src, 'decisions'), { recursive: true });
    fs.rmSync(join(hq, 'pub'), { recursive: true });
    fs.rmSync(join(hq, 'seat-state'), { recursive: true });
    fs.rmSync(memory, { recursive: true });
    sql("insert into msg_messages(body) values ('b');");
    fs.writeFileSync(mode, 'manifest');
    expectWrite('incr');
    const i1 = pointer(dest).incr[0]!;
    const first = JSON.parse(fs.readFileSync(join(dest, 'incr', i1, 'MANIFEST.json'), 'utf8')) as Manifest;
    deepStrictEqual(first.deleted, ['elanous/decisions', 'hq/pub', 'memory/notes__memory', 'seat-state']);
    strictEqual(first.ledgers.find((l) => l.path === 'decisions')?.present, false);
    for (const deleted of first.deleted) strictEqual(fs.existsSync(join(u.root, 'work/stage', deleted)), false);
    deepStrictEqual(pointer(copy).incr, []);
    strictEqual(fs.existsSync(join(copy, 'incr', i1, first.archive!)), true);
    strictEqual(fs.existsSync(join(copy, 'incr', i1, 'MANIFEST.json')), false);
    fs.rmSync(join(copy, 'incr', i1, first.archive!));

    // Reported upload success alone does not establish visibility.
    fs.writeFileSync(mode, 'archive');
    sql("insert into msg_messages(body) values ('c');");
    expectWrite('incr');
    const [, i2] = pointer(dest).incr;
    deepStrictEqual(pointer(copy).incr, []);
    strictEqual(fs.existsSync(join(copy, 'incr', i1, 'MANIFEST.json')), true);
    strictEqual(fs.existsSync(join(copy, 'incr', i1, first.archive!)), false);
    ok(!fs.readFileSync(transfers, 'utf8').includes(`incr/${i2}/`));
    observed?.('backup.copy.blocked', { missing: 'archive', blockedSeq: 2, pointerIncrementals: pointer(copy).incr.length });

    fs.writeFileSync(mode, 'healthy');
    fs.writeFileSync(transfers, '');
    expectWrite('tail');
    deepStrictEqual(pointer(copy).incr, [i1, i2]);
    const attempts = fs.readFileSync(transfers, 'utf8').trim().split('\n');
    deepStrictEqual(attempts, [
      `incr/${i1}/bundle.tar.zst.age`, `incr/${i1}/MANIFEST.json`,
      `incr/${i2}/bundle.tar.zst.age`, `incr/${i2}/MANIFEST.json`,
    ]);
    const target = join(u.root, 'restored');
    for (const path of ['decisions', '.restored/hq/pub', '.restored/memory/notes__memory', '.restored/seat-state']) {
      fs.mkdirSync(join(target, path), { recursive: true });
      fs.writeFileSync(join(target, path, 'stale'), 'stale');
    }
    fs.writeFileSync(join(target, 'decisions/local-secret.json'), 'keep');
    fs.writeFileSync(join(target, 'config.json'), 'keep');
    fs.renameSync(join(dest, 'LATEST.json'), join(dest, 'LATEST.saved'));
    const restored = run('restore', '--target', target, '--identity-file', id, '--tail', 'none');
    strictEqual(restored.code, 0, restored.out);
    const receipt = last(restored.out);
    deepStrictEqual(receipt.incr_applied, [i1, i2]);
    strictEqual(receipt.source, 'override1');
    strictEqual(receipt.msg_last_id, 3);
    deepStrictEqual(receipt.gaps, []);
    for (const path of ['decisions/stale', '.restored/hq/pub', '.restored/memory/notes__memory', '.restored/seat-state']) {
      strictEqual(fs.existsSync(join(target, path)), false);
    }
    strictEqual(fs.readFileSync(join(target, 'decisions/local-secret.json'), 'utf8'), 'keep');
    strictEqual(fs.readFileSync(join(target, 'config.json'), 'utf8'), 'keep');
    observed?.('backup.copy.recovered', { copiedSeqs: [1, 2], restoredRows: receipt.msg_last_id, removedRoots: first.deleted.length });

    fs.renameSync(join(dest, 'LATEST.saved'), join(dest, 'LATEST.json'));
    const fullFile = join(dest, 'full', fullId, 'MANIFEST.json');
    const full = JSON.parse(fs.readFileSync(fullFile, 'utf8'));
    full.createdAt = new Date(Date.now() - 49 * 3600_000).toISOString();
    fs.writeFileSync(fullFile, JSON.stringify(full));
    fs.rmSync(join(destinations(first), first.archive!));
    const stale = run('restore', '--target', target, '--identity-file', id, '--max-age-h', '48');
    strictEqual(stale.code, 1, stale.out);
    const refused = last(stale.out);
    strictEqual(refused.restored, false);
    strictEqual(refused.target_untouched, true);
    deepStrictEqual(refused.incr_applied, []);
    ok(refused.rpo_age_sec >= 49 * 3600);
    ok(refused.gaps.includes(`missing-archive:incr/${i1}`));
    ok(refused.gaps.includes(`after-gap:incr/${i2}`));
    ok(refused.gaps.includes('too-old:49h>48h'));
    strictEqual(Bun.spawnSync(['sqlite3', join(target, 'msg/messages.db'), 'select count(*) from msg_messages']).stdout.toString().trim(), '3');
    ok(!fs.readdirSync(u.root).some((p) => p.startsWith('restored.incoming-')));
    observed?.('backup.restore.stale-fallback-refused', { head: 'full', maxAgeHours: 48, targetUntouched: refused.target_untouched });

    const permitted = run('restore', '--target', join(u.root, 'permitted'), '--identity-file', id, '--max-age-h', '72');
    strictEqual(permitted.code, 0, permitted.out);
    const fallback = last(permitted.out);
    strictEqual(fallback.restored, true);
    strictEqual(fallback.msg_last_id, 1);
    deepStrictEqual(fallback.incr_applied, []);
    strictEqual(fallback.tail, null);
    ok(fallback.gaps.includes(`missing-archive:incr/${i1}`));

  } finally { fs.rmSync(u.root, { recursive: true, force: true }); }
}
