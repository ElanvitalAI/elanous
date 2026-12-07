import { test } from 'bun:test';
import { runSkillToolScene } from './skill-tool.js';

test('TOOL-SKILL-WRAP C1/C2/E1/E3/E4: plugin discovery, privacy, child-only secrets, missing folder and timeout', async () => {
  await runSkillToolScene('TOOL-SKILL-WRAP');
}, 30_000);

test('TOOL-BOOKFORGE-WRAP C4/E2: exact CLI output through the plugin capability and readiness', async () => {
  await runSkillToolScene('TOOL-BOOKFORGE-WRAP');
}, 120_000); // spawns the real eln CLI several times (20 s cap each) — a cold slow gate host (aws2 12-07) needs more than 30 s

test('TOOL-SKILL-WRAP-PHONE-LIKE-COMPANY names the field and rule before spawning', async () => {
  await runSkillToolScene('TOOL-SKILL-WRAP-PHONE-LIKE-COMPANY');
});
