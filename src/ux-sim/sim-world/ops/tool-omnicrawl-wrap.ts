// TOOL-OMNICRAWL-WRAP — omni-crawl runs through the real skill-tool wrapper and denied invocations are blocked first.
// Evidence for board cell TOOL-OMNICRAWL-WRAP (내부 문서 `INQUIRY-TO-PROPOSAL` §8): the real declarations loader
// and runner (src/kit/skill-tool/) drive the repo's omni-crawl declaration against a fake skill folder in ctx.universeRoot
// (the external boundary). Every done-when line is compared to an independent literal: the tool is declared in the
// catalog, each privacy-denied input is refused with its exact reason before probe, secret lookup or any output
// artifact, and a clean input still runs end to end.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { skillTools } from '../../../kit/skill-tool/declarations.js';
import { skillToolRunner } from '../../../kit/skill-tool/runner.js';
import type { SimWorldScenario } from '../types.js';

const childSecret = 'SIM-TOOL-OMNICRAWL-CHILD-SECRET';
const parentSentinelKey = 'SIM_TOOL_OMNICRAWL_PARENT_SENTINEL';
const begin = '---BEGIN_OMNI_CRAWL_JSON---';
const end = '---END_OMNI_CRAWL_JSON---';
const input = { company: 'Example Motors', domain: 'example.test', axis: 'news' };
const query = 'Example Motors example.test latest news announcements';
const denials = [
  { input: { ...input, company: 'reach us at person@example.test' },
    message: 'Input refused by privacy policy (company: email address)' },
  { input: { ...input, company: 'Example +1 (555) 010-2030 Motors' },
    message: 'Input refused by privacy policy (company: phone-like number)' },
  { input: { ...input, contactName: 'Example Person' },
    message: 'Input refused by privacy policy (undeclared field: contact or person-name field)' },
  { input: { ...input, axis: 'rumor' }, message: 'Input does not match tool schema' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TOOL-OMNICRAWL-WRAP',
    title: 'omni-crawl is a declared skill tool and privacy-denied invocations are blocked before probe or secret lookup',
    async run(ctx) {
      try {
        const write = (file: string, contents: string, mode?: number) => {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, contents, { mode });
        };
        const skillDir = join(ctx.universeRoot, 'omni-crawl-skill');
        mkdirSync(join(skillDir, 'scripts'), { recursive: true });
        const skill = realpathSync(skillDir);
        const bin = join(ctx.universeRoot, 'bin');
        const probeTrace = join(skill, 'probe-started');
        const out = join(ctx.universeRoot, 'out');
        const env = {
          ...process.env,
          PATH: [bin, process.env.PATH].join(':'),
          ELANOUS_SKILL_OMNI_CRAWL_DIR: skill,
          [parentSentinelKey]: 'SIM-TOOL-OMNICRAWL-PARENT-LEAK-SENTINEL',
        };
        // Fake external boundary: the run fails unless the wrapper passed exactly the child-only credentials,
        // the declared step env and the declared arguments — and nothing from the parent environment.
        write(join(skill, 'scripts/main.ts'), `
          if (process.env.FIRECRAWL_API_KEY !== ${JSON.stringify(childSecret)} ||
              process.env.TAVILY_KEY !== ${JSON.stringify(childSecret)} ||
              process.env.ELANOUS_KEEP_ENV_KEYS !== "1" ||
              process.env.${parentSentinelKey}) process.exit(21);
          if (!process.argv.includes("--json") || !process.argv.includes("--no-save")) process.exit(22);
          console.log(${JSON.stringify(begin)});
          console.log(JSON.stringify({ query: process.argv.at(-1), cwd: process.cwd() }));
          console.log(${JSON.stringify(end)});
        `);
        write(join(bin, 'bun'), `#!/bin/sh
if [ "$1" = "--version" ]; then touch "${probeTrace}"; fi
exec "${process.execPath}" "$@"
`, 0o755);

        const catalog = skillTools(ctx.universeRoot);
        const tool = catalog.tools.get('omni-crawl')?.tool;
        if (!tool || !('steps' in tool)) {
          const reason = 'omni-crawl is not a declared process tool in the skill-tool catalog';
          return { ok: false, diff: reason, reason };
        }
        assert.equal(tool.steps[0]?.cmd[0], 'bun');
        assert.deepEqual(tool.input.deny_patterns, ['email', 'phone', 'person_name_field']);
        assert.equal(tool.output.kind, 'json');

        const secretCalls: string[] = [];
        const runner = skillToolRunner(catalog, {
          env,
          secret: async name => {
            secretCalls.push(name);
            return childSecret;
          },
        });
        for (const denial of denials) {
          await assert.rejects(runner.run('omni-crawl', denial.input, out), { message: denial.message });
        }
        const blockedBeforeProbeOrSecrets = !existsSync(probeTrace) && !existsSync(out) && secretCalls.length === 0;
        assert.ok(blockedBeforeProbeOrSecrets, 'a denied invocation must not probe the skill, look up secrets or create output');

        const path = await runner.run('omni-crawl', input, out);
        assert.equal(path, join(out, 'research/news.json'));
        assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { query, cwd: skill });
        assert.equal(existsSync(probeTrace), true);
        assert.deepEqual(secretCalls, ['FIRECRAWL_API_KEY', 'TAVILY_API_KEY']);
        const receipts = readFileSync(join(out, 'tool-runs.jsonl'), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line) as { tool: string; step: string; rc: number; envKeys: string[] });
        assert.deepEqual(receipts.map(({ tool: id, step, rc }) => [id, step, rc]), [['omni-crawl', 'search', 0]]);
        assert.deepEqual(receipts.map(({ envKeys }) => envKeys), [['ELANOUS_KEEP_ENV_KEYS']]);
        assert.ok(!receipts.some(row => JSON.stringify(row).includes(childSecret)), 'receipts must not carry secret values');

        ctx.recorder.event('skill-tool.omnicrawl', {
          cell: 'TOOL-OMNICRAWL-WRAP',
          declared: 'omni-crawl',
          denied: denials.length,
          refusalMessages: denials.map(row => row.message),
          blockedBeforeProbeOrSecrets,
          probeRanForCleanInput: existsSync(probeTrace),
          secretCalls: [...secretCalls],
          receiptSteps: receipts.map(({ step, rc }) => ({ step, rc })),
          output: 'research/news.json',
        });
        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 1, costUsd: 0 });
        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        return { ok: false, diff, reason: diff };
      }
    },
  },
];
