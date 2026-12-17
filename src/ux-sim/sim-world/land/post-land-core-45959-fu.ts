import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-45959-FU',
  title: 'DR vault refuses partial hosts and preserves published bundles on MANIFEST failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graphs = join(import.meta.dir, '../../../../graphs/triggers');
    const graph = parse(read(join(graphs, 'cred-vault-sync.yaml')));
    const entry = graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node);
    const recipes = parse(read(join(graphs, 'recipes.yaml')));
    const bin = join(root, 'devices');
    const gcs = join(root, 'vault/cred');
    const mirror = join(root, 'remote/.elanous-cred-vault/cred');
    const alerts = join(root, 'alerts');
    mkdirSync(bin);
    for (const host of ['source', 'partial']) {
      const dir = join(root, host);
      mkdirSync(dir);
      writeFileSync(join(dir, 'cred-spec.tsv'), 'account\tuser\tcred\tbundle\taccount\nsettings\tuser\tconfig\tbundle\tsettings\n');
      writeFileSync(join(dir, 'settings'), 'config');
      for (const who of ['hq', 'crown']) writeFileSync(join(dir, 'cred-recipient-' + who + '.txt'), 'fixture');
    }
    const stub = (name: string, body: string) =>
      writeFileSync(join(bin, name), '#!/bin/bash\nset -eu\n' + body + '\n', { mode: 0o755 });
    stub('hostname', 'echo source');
    stub('date', 'case "$1" in +%Y%m%d-%H%M%S) echo 20261217-101900;; +%Y%m%d-%H%M) echo 20261217-1019;; *) exec /bin/date "$@";; esac');
    // Synthetic files only. Keep the real tar, fingerprint, manifest and publication logic.
    stub('zstd', 'cat "$5"');
    stub('age', 'cat > "$6"');
    stub('eln', '[ "$1" = notify ] && echo "$2" >> "$ROOT/alerts"');
    stub('gcloud', [
      '[ "$1" = storage ] || exit 0',
      'dest="$ROOT/${5#gs://}"',
      'if [[ "$FAIL" = yes && "$dest" = */MANIFEST.json ]]; then exit 1; fi',
      'mkdir -p "$(dirname "$dest")"',
      'cp "$4" "$dest"',
    ].join('\n'));
    stub('ssh', [
      'if [[ "$FAIL" = yes && "$6" = *MANIFEST.json.tmp* ]]; then exit 1; fi',
      'HOME="$ROOT/remote" exec bash -c "$6"',
    ].join('\n'));

    function fire(host: string, mode: 'scheduled' | 'bootstrap' | 'fail' = 'scheduled') {
      const home = join(root, host);
      const command = recipes[entry.recipe.slice(4)].command;
      const result = spawnSync('bash', ['-c', command + (mode === 'bootstrap' ? ' --bootstrap' : '')], {
        cwd: root, encoding: 'utf8', env: {
          NODE_ENV: 'test', HOME: home, ROOT: root, TMPDIR: root, PATH: bin + ':/usr/bin:/bin:/usr/sbin',
          ELANOUS_GRAPH_DIR: graphs, CRED_STATE_DIR: home, CRED_NO_KEYCHAIN: '1',
          CRED_BUCKETS: 'gs://vault', CRED_MIRROR_HOST: 'remote', CRED_MIRROR_TRIES: '1',
          FAIL: mode === 'fail' ? 'yes' : 'no',
        },
      });
      const row = JSON.parse(result.stdout.trim().split('\n').pop() || '{}');
      ctx.recorder.event('vault.trigger', { host, mode, rc: result.status, outcome: row.outcome, reason: row.refused ?? row.skipped });
      return { rc: result.status, row };
    }
    function published(id: string) {
      assert.equal(json(join(gcs, 'LATEST.json')).id, id);
      assert.equal(read(join(mirror, 'LATEST')), id + '\n');
      return [read(join(gcs, 'LATEST.json')), read(join(mirror, 'LATEST')), ...[gcs, mirror].flatMap(dir => {
        const manifest = join(dir, id, 'MANIFEST.json');
        assert.equal(json(manifest).id, id);
        const bundle = readFileSync(join(dir, id, 'bundle.tar.zst.age'));
        assert.ok(bundle.length > 0);
        return [read(manifest), bundle];
      })];
    }
    try {
      assert.equal(entry.recipe, 'cmd:cred-vault-sync');
      const account = join(root, 'source/account');
      writeFileSync(account, 'first');
      assert.equal(fire('source').rc, 4);
      assert.ok(!existsSync(gcs) && !existsSync(mirror));
      const boot = fire('source', 'bootstrap');
      assert.equal(boot.rc, 0);
      const first = boot.row.cred.results[0].id;
      assert.match(first, /^20261217-101900-[a-f0-9]{6}$/);
      published(first);

      writeFileSync(account, 'second');
      const scheduled = fire('source');
      assert.equal(scheduled.rc, 0);
      assert.equal(scheduled.row.outcome, 'ok');
      const id = scheduled.row.cred.results[0].id;
      assert.match(id, /^20261217-101900-[a-f0-9]{6}$/);
      assert.notEqual(id, first);
      const before = published(id);

      const state = join(root, 'partial/cred-state');
      const manifest = join(state, 'last-cred.manifest.json');
      for (const reason of ['no-local-manifest', 'local-manifest-unreadable']) {
        if (reason === 'local-manifest-unreadable') writeFileSync(manifest, '{');
        writeFileSync(alerts, '');
        const refused = fire('partial');
        assert.equal(refused.rc, 4);
        assert.equal(refused.row.outcome, 'fail');
        const status = json(join(state, 'status.json'));
        assert.equal(status.refused, reason);
        assert.equal(status.alerts[0][0], 'refused-' + reason);
        assert.ok(read(alerts).includes(reason));
        assert.ok(!existsSync(join(root, 'partial/cred-ledger.tsv')));
        assert.deepEqual(published(id), before);
      }
      writeFileSync(manifest, '{"host":"another-host"}');
      writeFileSync(alerts, '');
      const skip = fire('partial');
      assert.equal(skip.rc, 0);
      assert.deepEqual(skip.row, { outcome: 'none', skipped: 'host-changed' });
      assert.equal(read(alerts), '');
      assert.deepEqual(published(id), before);

      writeFileSync(account, 'third');
      const failed = fire('source', 'fail');
      assert.equal(failed.rc, 1);
      assert.equal(failed.row.outcome, 'fail');
      const attempt = failed.row.cred.results[0];
      assert.equal(attempt.gcs, 'fail');
      assert.equal(attempt.mirror, 'fail');
      assert.notEqual(attempt.id, id);
      for (const dir of [gcs, mirror]) {
        assert.ok(existsSync(join(dir, attempt.id, 'bundle.tar.zst.age')));
        assert.ok(!existsSync(join(dir, attempt.id, 'MANIFEST.json')));
      }
      assert.deepEqual(published(id), before);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
