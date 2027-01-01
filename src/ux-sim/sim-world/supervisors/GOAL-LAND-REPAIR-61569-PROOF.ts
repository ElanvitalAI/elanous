import { strict as assert } from 'node:assert';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CodexAppServerAgent } from '../../../acp/codex-app-server-agent.js';
import { spawnCodexAppServer } from '../../../acp/codex-app-server-client.js';
import type { SimWorldScenario } from '../types.js';

async function exercise(dir: string): Promise<void> {
  const record = join(dir, 'child.json');
  const executable = join(dir, 'codex-fixture');
  await mkdir(dir, { recursive: true });
  // Only the external Codex process is faked. It records selected fixture values and answers initialize.
  await writeFile(executable, `#!${process.execPath}\nconst fs = require('node:fs');\nconst rl = require('node:readline').createInterface({input: process.stdin});\nfs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({late: process.env.SIM_LATE_PARENT_VALUE, customer: process.env.GITHUB_TOKEN, allowed: process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY, private: process.env.ELANOUS_PROOF_PRIVATE, other: process.env.ANTHROPIC_API_KEY}));\nrl.on('line', line => { const request = JSON.parse(line); if (request.id !== undefined) console.log(JSON.stringify({jsonrpc:'2.0', id:request.id, result:{capabilities:{}, serverInfo:{}}})); });\n`, { mode: 0o755 });
  const previous = process.env.SIM_LATE_PARENT_VALUE;
  delete process.env.SIM_LATE_PARENT_VALUE;
  const agent = new CodexAppServerAgent({
    backendId: 'codex-app-server', cwd: dir, codexBinary: executable, idleTimeoutMs: 0,
    env: {
      CODEX_HOME: dir, GITHUB_TOKEN: 'customer-fixture', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      ELANOUS_PROOF_PRIVATE: 'private-fixture', ANTHROPIC_API_KEY: 'other-provider-fixture',
    },
    _threadIndexForTesting: { put() {}, get: () => null, touch: () => null, list: () => [] } as never,
    _spawnFactory: opts => {
      // Model a parent environment change after the agent captured its child environment.
      process.env.SIM_LATE_PARENT_VALUE = 'late-fixture';
      try { return spawnCodexAppServer(opts); }
      finally { delete process.env.SIM_LATE_PARENT_VALUE; }
    },
  });
  try {
    await agent.start();
    const seen = JSON.parse(await readFile(record, 'utf8')) as Record<string, string>;
    assert.equal(seen.late, undefined, 'late parent value reached Codex');
    assert.equal(seen.customer, 'customer-fixture', 'customer value was lost');
    assert.equal(seen.allowed, '1', 'allowed Elanous value was lost');
    assert.equal(seen.private, undefined, 'private Elanous value reached Codex');
    assert.equal(seen.other, undefined, 'another provider key reached Codex');
  } finally {
    try { await agent.stop(); }
    finally {
      if (previous === undefined) delete process.env.SIM_LATE_PARENT_VALUE;
      else process.env.SIM_LATE_PARENT_VALUE = previous;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61569-PROOF',
  title: 'Codex receives the filtered environment captured for its start',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'codex-env-proof');
    await mkdir(dir, { recursive: true });
    // A fresh fake universe prevents host account policy and live-test state from entering the proof.
    const child = Bun.spawn([process.execPath, import.meta.path, dir], {
      cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, NODE_ENV: 'test',
        ELANOUS_SIM_UNIVERSE: '1', ELANOUS_LLM_MODE: 'fake' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000,
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0 || !out.split(/\r?\n/).includes('CODEX_ENV_PROOF_OK')) {
      return { ok: false, diff: `Codex environment proof failed (${code}): ${err.slice(-1000) || out.slice(-1000)}` };
    }
    ctx.recorder.event('codex-child-environment', { customerPreserved: true, allowedPreserved: true, unrelatedExcluded: true });
    return { ok: true };
  },
}];

if (import.meta.main) {
  try { await exercise(process.argv[2]!); console.log('CODEX_ENV_PROOF_OK'); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
