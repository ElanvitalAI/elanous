// BLOCKED-IS-NOT-AN-ANSWER — when no provider is left, a program gets an error; only a person reads the refusal as text.
// S: streamLLM returned «[LLM PROVIDER BLOCKED] …» as the answer, so a kept page got it as its line and a talk as its summary.
// Q: what do the shipped callers end with when every provider refuses? A: the shipped router and callers; only the vendors' streams are synthetic.
// Observation: what each caller returns or throws. Decision: LLMOpts.personReads. Recovery: the caller's own error path (try later, next brain).
import { spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactConversation } from '../../../compact/summarize.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as brainHook from '../../../kit/brain-door/llm-hook.js';
import { PROVIDERS, streamLLM, type LLMOpts, type LLMProvider } from '../../../llm.js';
import { makeMemoryJudge } from '../../../memory.js';
import { generateOperatingShareSummary } from '../../../nexus/api/share-summary-requests.js';
import { oneLine } from '../../../saved/ask.js';
import { findIdeas } from '../../../saved/ideas.js';
import { resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MARK = '[LLM PROVIDER BLOCKED]', BRAIN = 'grok', WORDS = 'half an answer';
const ENV = ['NODE_ENV', 'ELANOUS_CONFIG_PATH', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_LLM_MODE', 'ELANOUS_PAID_FALLBACK', 'ELANOUS_SUBSTRATE', 'ELANOUS_POD_NAME', 'ELANOUS_LLM_MODEL', 'ELANOUS_MEMORY_JUDGE_MODEL', 'CODEX_HOME'] as const;

const page = { title: 'A page', body: 'Some words that were kept.' };
const ask = (opts: LLMOpts = {}): Promise<string> => streamLLM([{ role: 'user', content: 'hello' }], () => {}, opts);
const PROGRAMS: Readonly<Record<string, () => Promise<unknown>>> = {
  'the line under a kept page': () => oneLine(page),
  'ideas from kept things': () => findIdeas([{ id: 'one', ...page }] as never, 'en', ''),
  'the summary of a long talk': () => compactConversation([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]),
  'which memories matter': () => makeMemoryJudge()('which?'),
  'a summary somebody shares': () => generateOperatingShareSummary({ extractedBody: 'Some words.' } as never),
  'any other program': () => ask(),
};
const end = (work: Promise<unknown>) => work.then(value => ({ value: JSON.stringify(value) }), (error: Error) => ({ error: error.message }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BLOCKED-IS-NOT-AN-ANSWER',
  title: 'With no provider left a program gets an error, and only a person reads the refusal',
  run: async () => {
    const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
    const root = mkdtempSync(join(tmpdir(), 'blocked-answer-'));
    const undo: Array<{ mockRestore(): void }> = [];
    let half = false;
    try {
      for (const k of ENV) delete process.env[k];
      writeFileSync(join(root, 'config.json'), JSON.stringify({ llm: { provider: 'auto' } }));
      setElanousConfigDir(root);
      Object.assign(process.env, { NODE_ENV: 'test', ELANOUS_CONFIG_PATH: join(root, 'config.json'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'real', CODEX_HOME: join(root, '.codex') });
      resetUserConfig();
      for (const [who, p] of Object.entries(PROVIDERS as Record<string, LLMProvider>)) {
        const open = spyOn(p, 'available'); open.mockReturnValue(who === BRAIN); undo.push(open);
        const stream = spyOn(p, 'streamChat'); undo.push(stream);
        stream.mockImplementation((async function* () {
          if (half) yield { type: 'text' as const, delta: WORDS };
          throw Object.assign(new Error('429 usage_limit_reached: quota exhausted'), { status: 429 });
        }) as never);
      }
      const report = spyOn(brainHook, 'reportLlmProviderFailure'); report.mockImplementation(() => {}); undo.push(report);
      const red: string[] = [];
      for (const [name, work] of Object.entries(PROGRAMS)) {
        const got = await end(work());
        if (!('error' in got) || !got.error.includes(MARK)) red.push(`${name}: ${JSON.stringify(got)}`);
      }
      const person = await end(ask({ personReads: true }));
      if (!('value' in person) || !person.value.includes(MARK)) red.push(`a person: ${JSON.stringify(person)}`);
      half = true;
      const cut = await end(ask());
      if (!('error' in cut)) red.push(`a half answer for a program: ${JSON.stringify(cut)}`);
      const read = await end(ask({ personReads: true }));
      if (!('value' in read) || !read.value.includes(WORDS) || !read.value.includes(MARK)) red.push(`a half answer for a person: ${JSON.stringify(read)}`);
      return red.length ? simWorldFailure(red.join('\n')) : { ok: true };
    } finally {
      for (const u of undo.reverse()) u.mockRestore();
      resetElanousConfigDir();
      for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      resetUserConfig();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
