import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { dispatchMeta } from '../../../../apps/pwa/src/lib/chat-runtime';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/pwa/hot-file-split-chat-runtime.yaml', import.meta.url), 'utf8')) as {
  scenarios: Array<{ id: string }>;
  proof: { baselineLines: number; runtime: string; modules: string[]; command: string; ordinaryInput: string; sessionId: string };
};
const policy = pack.proof;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: pack.scenarios[0]!.id,
  title: 'Chat commands and HUD have separate homes and the existing dispatcher still handles input',
  async run(ctx) {
    const runtimePath = resolve(import.meta.dir, '../../../..', policy.runtime);
    const runtime = readFileSync(runtimePath, 'utf8');
    const lines = runtime.trimEnd().split('\n').length;
    const modules = policy.modules.filter((name) =>
      runtime.includes(`'./${name}'`) && Bun.file(resolve(dirname(runtimePath), `${name}.ts`)).size > 0);
    const sessionId = `${policy.sessionId}-${ctx.seed}`;
    const commandContext = {
      client: new DaemonClient({ baseUrl: '', token: '', provider: '' }),
      sessionId,
      provider: '',
      setSessionId() { throw new Error('Session unexpectedly changed'); },
    };
    const result = await dispatchMeta(policy.command, commandContext);
    const ordinary = await dispatchMeta(policy.ordinaryInput, commandContext);
    const evidence = { before: policy.baselineLines, after: lines, modules, result, ordinary };
    ctx.recorder.event('pwa.chat-runtime-split', evidence);
    const ok = lines < policy.baselineLines && modules.length === policy.modules.length
      && result?.text === `session = ${sessionId}` && ordinary === null;
    return ok ? { ok: true } : { ok: false, reason: 'chat-runtime-split', diff: JSON.stringify(evidence) };
  },
}];
