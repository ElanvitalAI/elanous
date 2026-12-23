// BASELINE-READS-ONE-BY-ONE — one slow reading on HQ does not hide the others. Real guardian policy, engine and Python program; the clock of the slow
// command is made up. Seen 12-24 01:05 and 02:05: HQ was written down as «not answering» and its relay, seven items in all, was not judged.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge, type ConvergeTarget } from '../../../loop-agent/v3/state-converge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BASELINE-READS-ONE-BY-ONE',
  title: 'A slow reading on HQ is asked alone, and only what stays slow is not measured',
  async run({ universeRoot, recorder }) {
    const compiled = lintAgentDir(resolve('graphs/loop-agents/guardian'));
    if (compiled.errors.length) return { ok: false, reason: 'The guardian does not compile', diff: compiled.errors.join('; ') };
    const shipped = compiled.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
    const items = shipped.items.filter(x => ['colorterm-zshenv', 'llm-config-drift', 'brain-relay-resident'].includes(x.id));
    const at = (name: string, relaySec: number, away: readonly string[] = []) => {
      const root = join(universeRoot, name), home = join(root, 'home'), bin = join(home, '.local/share/elanous/bin'); mkdirSync(bin, { recursive: true });
      writeFileSync(join(home, '.zshenv'), 'export COLORTERM=plain\n');   // one real drift, to be fixed in the same round
      writeFileSync(join(bin, 'elanous'), '#!/bin/sh\ncase "$1 $2" in "brain relay") echo resident=yes ;; esac\nexit 0\n'); chmodSync(join(bin, 'elanous'), 0o755);
      const asked: string[] = [];
      const exec = (t: ConvergeTarget, program: string, timeoutSec: number): string | null => {
        const args = JSON.parse(Buffer.from(/ARGS = '([^']+)'/u.exec(program)![1]!, 'base64').toString()) as { op: string };
        asked.push(`${args.op} ${timeoutSec}`);
        if (away.includes(t.id) || (JSON.stringify(args).includes('"relay"') && relaySec > timeoutSec)) return null;
        const r = spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: 20_000, env: { ...process.env, HOME: home } });
        return r.status === 0 ? r.stdout : null;
      };
      const complete: boolean[] = [];
      const r = runStateConverge({ ...shipped, targets: { self: 'hq', ledger: null, hosts: ['far'] }, items: items.map(x => ({ ...x, on: x.on === 'self' ? 'self' as const : 'all' as const })) }, {
        at: '2026-12-24T00:00:00.000Z', nowMs: Date.parse('2026-12-24T00:00:00.000Z'), stateRoot: root, sent: {}, ledgerHosts: () => [], selfHost: () => 'hq',
        exec, mark: () => {}, post: () => 1, ladder: (det, _o, o) => { if (det === 'baseline-drift') complete.push(o.complete); },
      });
      return { unreachable: r.unreachable, hq: Object.fromEntries(r.results.filter(x => x.target === 'hq').map(x => [x.item, x.status])), judgedAll: complete[0], farAsked: asked.length > 0 && r.results.some(x => x.target === 'far'), said: /못 잼 hq:brain-relay-resident/u.test(r.kpi.value) };
    };
    const seen = { quick: at('quick', 1), slow: at('slow', 40), stuck: at('stuck', 900), hqDead: at('dead', 1, ['hq']), farAway: at('far', 1, ['far']) };
    recorder.event('baseline.reads', seen);
    const good = { 'colorterm-zshenv': 'converged', 'llm-config-drift': 'ok', 'brain-relay-resident': 'ok' };
    const want = {
      quick: { unreachable: [], hq: good, judgedAll: true, farAsked: true, said: false },
      slow: { unreachable: [], hq: good, judgedAll: true, farAsked: true, said: false },
      stuck: { unreachable: [], hq: { ...good, 'brain-relay-resident': 'not-measured' }, judgedAll: false, farAsked: true, said: true },
      hqDead: { unreachable: ['hq'], hq: {}, judgedAll: false, farAsked: true, said: false },
      farAway: { unreachable: ['far'], hq: good, judgedAll: false, farAsked: false, said: false },
    };
    const flat = (o: object) => JSON.stringify(o, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
    return flat(seen) === flat(want) ? { ok: true } : { ok: false, reason: 'A slow reading hid the others, or was called drift', diff: JSON.stringify({ seen, want }) };
  },
}];
