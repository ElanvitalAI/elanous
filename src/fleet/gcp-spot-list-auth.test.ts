import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('GCP spot inventory distinguishes failed or invalid reads from a verified empty list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-list-'));
  try {
    const helper = join(dir, 'helper');
    writeFileSync(helper, '#!/bin/sh\nprintf "GCP_AUTH_MODE=legacy\\nGCP_KEEP_ON_LABELS=elanous-keep-on\\n"\n');
    chmodSync(helper, 0o755);
    const gcloud = join(dir, 'gcloud');
    const run = (script: string) => {
      writeFileSync(gcloud, '#!/bin/sh\n' + script + '\n');
      chmodSync(gcloud, 0o755);
      return spawnSync('bash', [resolve('scripts/res/spot-actuator.sh'), 'list', '-', '{"provider":"gcp","project":"fake"}'], {
        env: { ...process.env, ELANOUS_CLOUD_CLI_DIR: dir, ELANOUS_GCP_KEYLESS_ENV: helper }, encoding: 'utf8',
      });
    };
    for (const script of ['exit 1', 'exit 0', "printf 'null'", "printf '{}'"]) {
      const result = run(script);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout).error).toBe('list failed');
    }
    const empty = run("printf '[]'");
    expect(empty.status).toBe(0);
    expect(JSON.parse(empty.stdout)).toEqual({ instances: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
