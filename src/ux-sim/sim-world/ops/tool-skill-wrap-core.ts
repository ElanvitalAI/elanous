// TOOL-SKILL-WRAP-CORE — Tools call declared skills in place with probe-verified readiness (tool@1).
// Done-when: sim scene elan/TOOL-SKILL-WRAP PASS ⊕ test-universe `eln elan tool probe --json` raw output.
// origin/main already implements the tool@1 contract (schema graphs/_schema/tool.v1.schema.yaml · runner
// src/kit/skill-tool/ · CLI `elan tool run|probe`), so this scene ships no product change: it drives the
// real paths against fake devices in ctx.universeRoot and pins each done-when line to independent literals.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { runSkillToolScene } from '../elan/skill-tool.js';
import type { SimWorldScenario } from '../types.js';

type ProbeRow = { tool: string; ready: boolean; why: string | null; host: string };

const noTypst = 'Typst 0.14 or newer is required.';
const write = (file: string, contents: string, mode?: number) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents, { mode });
};

/** Run the real CLI in a test universe (config/state = root) and return its raw `--json` stdout line. */
async function probeRaw(root: string, env: NodeJS.ProcessEnv): Promise<string> {
  const child = spawnElanousBun(['--config-dir', root, 'elan', 'tool', 'probe', '--json'],
    { stateDir: root, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 20_000 });
  child.stdin.end();
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  assert.equal(code, 0, stderr.trim());
  assert.equal(stdout.trim().split('\n').length, 1, 'probe --json must print one raw JSON line');
  return stdout.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TOOL-SKILL-WRAP-CORE',
    title: 'Tools call declared skills in place with probe-verified readiness (tool@1)',
    async run(ctx) {
      // Done-when line 1 — the registered elan/TOOL-SKILL-WRAP scene must PASS: run it for real (declaration
      // parsing, privacy fence, child-only secrets, step receipts, plugin discovery, timeout kill).
      const summary = await runSkillToolScene('TOOL-SKILL-WRAP');
      assert.deepEqual(summary, {
        receipts: [['search', 0]],
        privacy: 'refused before probe',
        missing: 'locate',
        timeout: 'timeout',
        plugin: 'ready',
      });
      ctx.recorder.event('tool-skill-wrap.scene', { scene: 'elan/TOOL-SKILL-WRAP', pass: true });

      // Fake devices for the test universe: a locatable skill folder and a fake python3 so the bookforge
      // adapter probe answers deterministically; the omni-crawl probe's `bun --version` uses the real bun.
      const root = ctx.universeRoot;
      const skill = join(root, 'skill');
      const bin = join(root, 'bin');
      write(join(skill, 'scripts/main.ts'), 'process.exit(0)\n');
      write(join(bin, 'python3'), `#!/bin/sh\nprintf '%s\\n' '{"ok":false,"why":"${noTypst}"}'\nexit 1\n`, 0o755);
      const baseEnv = {
        PATH: [bin, process.env.PATH].join(':'),
        HOME: root,
        TMPDIR: root,
        NODE_ENV: 'test' as const,
      };

      // Done-when line 2 — test-universe `eln elan tool probe --json` raw output, both tool rows pinned.
      const host = hostname();
      const ready = await probeRaw(root, { ...baseEnv, ELANOUS_SKILL_OMNI_CRAWL_DIR: skill });
      const readyRows = JSON.parse(ready) as ProbeRow[];
      assert.deepEqual(readyRows.find(row => row.tool === 'bookforge'),
        { tool: 'bookforge', ready: false, why: noTypst, host });
      assert.deepEqual(readyRows.find(row => row.tool === 'omni-crawl'),
        { tool: 'omni-crawl', ready: true, why: null, host });
      ctx.recorder.event('tool-skill-wrap.probe', { skill: 'present', raw: ready });
      ctx.recorder.event('simkit.metric', { rows: readyRows.length, ready: 1 });

      // Edge — a skill folder that is not there reports the not-ready reason through the same raw output.
      const missing = await probeRaw(root, { ...baseEnv, ELANOUS_SKILL_OMNI_CRAWL_DIR: join(root, 'skill-missing') });
      const missingRows = JSON.parse(missing) as ProbeRow[];
      assert.deepEqual(missingRows.find(row => row.tool === 'omni-crawl'),
        { tool: 'omni-crawl', ready: false, why: 'locate', host });
      ctx.recorder.event('tool-skill-wrap.probe', { skill: 'missing', raw: missing });
      return { ok: true };
    },
  },
];
