// RESULT-SAYS-ONLY-WHAT-TO-DO — the words after making an app hold no command, folder, port or network name.
// Runs the real runLocalAppBuild with a fake start and pins C1 (clean person-facing message + builder details in
// forTheBuilder), E1 (did not start), and U1 (made on this computer).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAppBuild } from '../../../agent/app-build-plugin.js';
import type { CapabilityProbe } from '../../../graph-runner/app-build/capability-resolution.js';
import { runLocalAppBuild } from '../../../graph-runner/app-build/local-build.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'RESULT-SAYS-ONLY-WHAT-TO-DO';

const FORBIDDEN: readonly RegExp[] = [
  /\/Users\//i, /\/tmp\//i, /\/var\//i, /eln-local-build-/,
  /backend\/entry\.ts/i, /frontend\/index\.html/i, /eln-app\.json/i, /ARCHITECTURE\.md/i,
  /\bkill\s+\d+/i, /\btailscale\b/i, /\beln\b/i, /\bbun\b/i,
  /\b315\d{2}\b/, /:\d{4,5}\b/, /\bpid\b/i, /\b48213\b/,
  /\btailnet\b/i, /\blocalhost\b/i, /127\.0\.0\.1/, /\bbackend\b/i, /\bhealth\b/i,
  /\bNODE_ENV\b/, /\bELN_[A-Z0-9_]+\b/, /\bTMPDIR\b/, /\bPORT\b/,
  /\bOPENROUTER_API_KEY\b/, /\bOPENAI_API_KEY\b/, /\bANTHROPIC_API_KEY\b/, /\bGEMINI_API_KEY\b/, /_API_KEY\b/,
];

function checkClean(message: string, expectedUrl?: string): string | null {
  const urls = message.match(/https?:\/\/[^\s)]+/g) ?? [];
  if (expectedUrl) {
    if (urls.length !== 1 || urls[0] !== expectedUrl) return `expected single url ${expectedUrl}, got ${JSON.stringify(urls)}`;
    if (!message.includes(`[열어 보기](${expectedUrl})`) && !message.includes(`[Open](${expectedUrl})`)) {
      return `url is not in the open link: ${message}`;
    }
  } else if (urls.length > 0) {
    return `unexpected url in message: ${JSON.stringify(urls)}`;
  }
  const stripped = message.replace(/\[(열어 보기|Open)\]\(https?:\/\/[^\s)]+\)/g, '[$1]');
  for (const pattern of FORBIDDEN) {
    if (pattern.test(stripped)) return `forbidden pattern ${pattern} matched in message: ${stripped}`;
  }
  return null;
}

const providerProbe = async (): Promise<CapabilityProbe> => ({
  llmSecrets: [],
  secretNames: [],
  local: { tools: [] },
  provider: { name: 'openrouter', model: 'example/model', baseUrl: 'https://openrouter.ai/api/v1', hasKey: true, injectable: true },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The words after making an app hold no command, folder, port or network name',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const root = join(ctx.universeRoot, 'work');
    mkdirSync(root, { recursive: true });

    // U1 + C1: made on this computer (Korean and English).
    for (const [ask, ko] of [['번역 앱 만들어 줘', true], ['Build a translation app', false]] as const) {
      const made = await runLocalAppBuild({ ask, cwd: root }, { addressDoor: async () => 'open',
        probe: providerProbe,
        start: async () => ({ started: true, port: 31541, localUrl: 'http://127.0.0.1:31541/', stop: 'kill 48213' }),
      });
      const cleanErr = checkClean(made.message, 'http://127.0.0.1:31541/');
      if (cleanErr) return fail(cleanErr);
      const localOnly = ko ? '이 컴퓨터에서만 열 수 있습니다.' : 'It runs only on this computer.';
      if (!made.message.includes(localOnly)) return fail(`missing local-only notice: ${made.message}`);
      if (!made.message.includes(ko ? '- 고치기: 바꿀 곳을 말해 주세요' : '- Edit: tell me what to change')
        || !made.message.includes(ko ? '- 공개하기' : '- Publish')) {
        return fail(`missing choices in message: ${made.message}`);
      }
      if (!made.forTheBuilder.startsWith('Do not repeat any of this to the person.\n')
        || !made.forTheBuilder.includes(made.workspace) || !made.forTheBuilder.includes('kill 48213')) {
        return fail(`forTheBuilder missing header/workspace/stop: ${made.forTheBuilder}`);
      }

      // E1: the app did not start.
      const notStarted = await runLocalAppBuild({ ask, cwd: root }, { addressDoor: async () => 'open',
        probe: providerProbe,
        start: async () => ({ started: false, reason: 'health check failed on 127.0.0.1:31542 (pid 48213)' }),
      });
      const nsErr = checkClean(notStarted.message);
      if (nsErr) return fail(nsErr);
      const expectedNs = ko
        ? '아직 열 수 없습니다. 제가 고친 뒤 다시 알려 드리겠습니다.'
        : 'It cannot be opened yet. I will fix it and let you know again.';
      if (notStarted.message !== expectedNs) return fail(`unexpected not-started message: ${notStarted.message}`);
      if (!notStarted.forTheBuilder.includes('health check failed on 127.0.0.1:31542 (pid 48213)')) {
        return fail(`forTheBuilder missing failure reason: ${notStarted.forTheBuilder}`);
      }
    }

    // The same through the tool the AI calls: a choice still open, a page that is only a frame, an address other devices can open.
    const tool = (ask: string, probe: () => Promise<CapabilityProbe>, tailnetUrl?: string) => runAppBuild('app_build', { ask }, { surface: 'tui', cliToolCwd: root }, {
      localRun: (input) => runLocalAppBuild(input, { addressDoor: async () => 'open', probe, start: async () => ({ started: true, port: 31543, localUrl: 'http://127.0.0.1:31543/', ...(tailnetUrl ? { tailnetUrl } : {}),
        reason: 'tailnet 공유 안 됨(tailscale-down)', stop: 'kill 48213' }) }) });
    const noKey = async (): Promise<CapabilityProbe> => ({ llmSecrets: [], secretNames: [], local: { tools: [] } });
    for (const [what, out, url] of [
      ['choice', await tool('번역 앱 만들어 줘', noKey), 'http://127.0.0.1:31543/'], ['choice in English', await tool('Build a translation app', noKey), 'http://127.0.0.1:31543/'],
      ['frame', await tool('홈페이지 만들어 줘', providerProbe), undefined], ['other devices', await tool('번역 앱 만들어 줘', providerProbe, 'https://host.example:31543/'), 'https://host.example:31543/'],
    ] as const) {
      const words = out.message ?? '';
      const err = checkClean(words, url);
      if (err) return fail(`${what}: ${err}`);
      if (!out.local || words.includes(out.local.workspace) || !out.forTheBuilder?.includes(out.local.workspace)) return fail(`${what}: the folder belongs to the builder only: ${words}`);
      if (what === 'choice in English' && /[가-힣]/.test(words)) return fail(`Korean words for an English request: ${words}`);
      if (what.startsWith('choice') && !/\n1\) /.test(words)) return fail(`${what}: no choice in: ${words}`);
      if (out.buildComplete !== (what !== 'frame')) return fail(`${what}: buildComplete ${out.buildComplete}`);
    }

    ctx.recorder.event('desktop.result-says-only-what-to-do', { checked: ['made', 'not-started', 'choice', 'frame', 'other-devices'] });
    return { ok: true };
  },
}];
