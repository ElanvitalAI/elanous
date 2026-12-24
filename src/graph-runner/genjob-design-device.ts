import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardFromPrompt } from '../design/board-from-prompt.js';
import { createDesignStore } from '../design/design-store.js';
import { defaultDesignSystemsDir, listDesignSystems } from '../design/design-systems.js';
import type { DesignGenPorts } from './genjob-design-provider.js';
import { processOwner, processOwnerState, type ProcessOwner } from './run-owner.js';

type Cost = { usd: number | null; credits: number | null; payer: string };
type Job = ({ state: 'running' } | { state: 'failed'; why: string } | { state: 'done'; draft: unknown }) & { cost?: Cost; owner?: ProcessOwner | null; began?: string };

/** Durable local board generation. A process interruption leaves the order pending, never reissues it. */
export function createDesignBoardDevice(options: {
  root: string;
  projectRoot?: string;
  ask(system: string, user: string): Promise<string>;
  now?: () => string;
  systemsDir?: string;
  cost?: Cost;
}): DesignGenPorts {
  const dir = join(options.root, '.elanous', 'design', 'jobs');
  const path = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid design job');
    return join(dir, `${id}.json`);
  };
  const save = (id: string, job: Job) => {
    const file = path(id);
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify({ ...job, cost: options.cost }), { mode: 0o600 });
    renameSync(temp, file);
  };
  const load = (id: string): Job => JSON.parse(readFileSync(path(id), 'utf8')) as Job;
  const now = options.now ?? (() => new Date().toISOString());
  return {
    findSystem: async id => listDesignSystems(options.systemsDir ?? defaultDesignSystemsDir()).find(system => system.id === id) ?? null,
    async submit(input) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const jobId = randomUUID();
      writeFileSync(path(jobId), JSON.stringify({ state: 'running', cost: options.cost, owner: processOwner(process.pid), began: now() }), { flag: 'wx', mode: 0o600 });
      void (async () => {
        try {
          const generated = await boardFromPrompt({ prompt: input.ask, device: 'web', now: now() },
            (system, user) => options.ask(`${system}\nDesign kind: ${input.kind}. Use this theme: ${JSON.stringify(input.theme)}.`, user));
          if ('question' in generated) { save(jobId, { state: 'failed', why: generated.question }); return; }
          const { swatch, fonts } = input.theme;
          const tokens = Object.fromEntries(Object.entries({ ...swatch, 'font-display': fonts.display, 'font-body': fonts.body }).filter(([, value]) => value));
          const board = createDesignStore({ projectRoot: options.projectRoot ?? options.root }).saveBoard({ ...generated.board, themeTokens: tokens });
          save(jobId, { state: 'done', draft: { kind: input.kind, theme: input.theme, defaultTheme: input.defaultTheme, board } });
        } catch {
          save(jobId, { state: 'failed', why: 'Design generation failed' });
        }
      })();
      return { jobId };
    },
    async poll(id) {
      const job = load(id);
      if (job.state === 'running') {
        const state = processOwnerState(job.owner);
        return state === 'running' ? { state } : { state, ...(job.began ? { began: job.began } : {}) };
      }
      return job.state === 'done' ? { state: 'done', resultId: id } : job;
    },
    async fetch(id) {
      const job = load(id);
      if (job.state !== 'done') throw new Error('Design is not ready');
      return { bytes: new TextEncoder().encode(JSON.stringify(job.draft)), mime: 'application/json' };
    },
    async cost(id) {
      return load(id).cost ?? { usd: null, credits: null, payer: 'unknown' };
    },
  };
}
