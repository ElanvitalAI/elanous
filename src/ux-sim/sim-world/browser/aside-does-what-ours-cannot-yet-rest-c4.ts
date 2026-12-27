// ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C4 — Two jobs moved for the same reason are one line with count two
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { BROWSER_CONTRACT_RUNTIMES, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const tool = (id: string) => BROWSER_CONTRACT_RUNTIMES.find((runtime) => runtime.id === id)!;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C4',
    title: 'Two jobs moved for the same reason are one line with count two',
    async run(ctx) {
      let companionUp = false;
      const contract = new BrowserContract(parseContractPolicy(), {
        present: (body) => body === 'desktop' || (body === 'companion' && companionUp),
        runTool: async (name) => {
          if (name === 'desktop_browser_open') return { ok: false, code: 'failed', output: 'captcha required' };
          if (name === 'companion_browser_state') return { ok: true, paired: true, shared: [{ tabId: 1, active: true }] };
          if (name === 'companion_browser_navigate') return { ok: false, code: 'failed', output: 'session expired' };
          return { ok: true, output: 'ok' };
        },
        visitDriver: async (provider) => {
          if (provider === 'aside') {
            return {
              probe: async () => ({ ok: true }),
              visit: async (req) => ({
                url: req.url,
                title: 'Aside Visit',
                text: 'ok',
                screenshotPath: null,
                session: { isolation: 'human', passwordFields: 0 },
              }),
            };
          }
          return {
            probe: async () => ({ ok: false, code: 'unavailable', reason: 'ego-lite not installed' }),
            visit: async () => { throw new Error('ego-lite unavailable'); },
          };
        },
        shotPath: (body) => join(ctx.universeRoot, `${body}.png`),
        configDir: () => ctx.universeRoot,
        now: () => 1_700_000_000_000,
      });
      setBrowserContract(contract);
      try {
        const j1 = await tool('browser_act').run({ action: 'open', need: 'any', url: 'https://portal-a.example/form' }, { surface: 'mcp' } as never) as Record<string, unknown>;
        const j2 = await tool('browser_act').run({ action: 'open', need: 'any', url: 'https://portal-b.example/form' }, { surface: 'mcp' } as never) as Record<string, unknown>;
        if (j1.ok !== true || j1.body !== 'aside' || j2.ok !== true || j2.body !== 'aside') {
          return simWorldFailure('expected both jobs to move to aside', JSON.stringify({ j1, j2 }));
        }
        companionUp = true;
        const j3 = await tool('browser_act').run({ action: 'open', need: 'any', url: 'https://portal-c.example/form' }, { surface: 'mcp' } as never) as Record<string, unknown>;
        if (j3.ok !== true || j3.body !== 'aside') {
          return simWorldFailure('expected third job to move to aside', JSON.stringify(j3));
        }

        const bodies = await tool('browser_bodies').run({}, { surface: 'mcp' } as never) as Record<string, unknown>;
        const output = String(bodies.output ?? '');
        const movedLines = output.split('\n').filter((line) => line.startsWith('moved:'));
        const captchaLines = movedLines.filter((line) => line.includes('captcha required'));
        if (captchaLines.length !== 1 || captchaLines[0] !== 'moved: captcha required (2)') {
          return simWorldFailure('expected one grouped line with count 2 for captcha required', JSON.stringify({ movedLines, output }));
        }
        if (!movedLines.includes('moved: session expired (1)')) {
          return simWorldFailure('expected separate line with count 1 for session expired', JSON.stringify(movedLines));
        }
        if (!output.includes('need signed-in:') || (bodies.bodies as Record<string, { ok: boolean }>).desktop?.ok !== true) {
          return simWorldFailure('existing browser_bodies status output regressed', output);
        }

        // Edge: a truncated/malformed line in friction.jsonl must not crash or inflate counts.
        appendFileSync(join(ctx.universeRoot, 'browser-contract', 'friction.jsonl'), '{"body":"desktop","movedTo":\n');
        const afterBroken = await tool('browser_bodies').run({}, { surface: 'mcp' } as never) as Record<string, unknown>;
        const afterLines = String(afterBroken.output ?? '').split('\n').filter((line) => line.startsWith('moved:'));
        if (afterLines.filter((line) => line === 'moved: captcha required (2)').length !== 1) {
          return simWorldFailure('broken ledger line altered grouped movement count', JSON.stringify(afterLines));
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 4 });
        return { ok: true };
      } finally {
        setBrowserContract(null);
      }
    },
  },
];
