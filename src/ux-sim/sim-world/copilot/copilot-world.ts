// COPILOT-GOAL-CONDUCTOR scenes — the fake world: three plain (non-git) folders with real files, a scripted brain (clarify · plan ·
// judge) and scripted bodies. The bodies write REAL files and speak their OWN wire formats — claude stream-json, codex exec --json,
// agy ACP tool events — which go through the REAL normalizer the mission door uses (parseMissionStreamWorkerEvents); the Elanous
// body emits native worker events. Everything else is real: graphs/work/copilot-goal.yaml, src/copilot/* handlers, the folder
// ports (snapshot diff · checks · previews), autopsy@1's classify-failure. Goals carry no hints — the folders hold the facts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMissionStreamWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import type { CopilotBodyId } from '../../../copilot/events.js';
import { folderPreview, folderReadText, folderRunCommand, folderSnapshot, folderWorld } from '../../../copilot/folder.js';
import type { CopilotPolicy, OutcomeRow } from '../../../copilot/goal.js';
import type { CopilotPorts, HumanCard, PartRunRequest, PartRunResult } from '../../../copilot/graph.js';
import type { WorkerEvent } from '../../../worker/contract.js';

export interface SimGoal {
  readonly id: string;
  readonly goal: string;
  readonly files: Readonly<Record<string, string>>;
  readonly clarify: unknown;
  readonly plan: unknown;
  /** judge question → words the artifact must hold for «yes» (the scripted judge READS the file). */
  readonly judge: Readonly<Record<string, readonly string[]>>;
  /** part id → the files a correct try writes. */
  readonly correct: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** part id → the files a flawed try writes (and still claims «done»). */
  readonly flawed: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const SALES = 'region,amount\nnorth,120\nsouth,80\nnorth,30\neast,50\n';
const TEAM = '[{"name":"Ada","role":"lead"},{"name":"Lin","role":"design"}]\n';
const TEMPS = '21.5\n-3\n37\n';

export const SIM_GOALS: readonly SimGoal[] = [
  {
    id: 'G1', goal: 'Summarize the sales in this folder into a short report with the total per region.', files: { 'sales.csv': SALES },
    clarify: { deliverable: 'report.md with totals per region', constraints: ['markdown'], questions: [],
      doneWhen: [{ id: 'c1', kind: 'file', path: 'report.md', contains: 'Total' },
        { id: 'c2', kind: 'judge', question: 'Does report.md give a total for every region in sales.csv?', paths: ['report.md', 'sales.csv'] }] },
    plan: { parts: [{ id: 'p1', title: 'Write the regional sales report', kind: 'data', brief: 'Read sales.csv, sum amount per region, write report.md with a Total line per region.', dependsOn: [], checks: ['c1', 'c2'] }] },
    judge: { 'Does report.md give a total for every region in sales.csv?': ['north', 'south', 'east'] },
    correct: { p1: { 'report.md': '# Sales\n\n| region | Total |\n|---|---|\n| north | 150 |\n| south | 80 |\n| east | 50 |\n' } },
    flawed: { p1: { 'report.md': '# Sales\n\nnorth 150, south 80\n' } },
  },
  {
    id: 'G2', goal: 'Make a small static page that shows the team list.', files: { 'team.json': TEAM },
    clarify: { deliverable: 'index.html listing the team', constraints: ['no build step'], questions: [],
      doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html', contains: '<ul' }, { id: 'c2', kind: 'command', argv: ['grep', '-q', 'Lin', 'index.html'], expectExit: 0 }] },
    plan: { parts: [{ id: 'p1', title: 'Team page', kind: 'design', brief: 'Write index.html with a <ul> of every name in team.json.', dependsOn: [], checks: ['c1', 'c2'] }] },
    judge: {},
    correct: { p1: { 'index.html': '<!doctype html><html><head><title>Team</title></head><body><h1>Launch team</h1><p>Meet the team behind the launch.</p><ul><li>Ada — lead</li><li>Lin — design</li></ul><p>Contact the team for launch updates.</p></body></html>\n' } },
    flawed: { p1: { 'index.html': '<!doctype html><title>Team</title><ul><li>Ada — lead</li></ul>\n' } },
  },
  {
    id: 'G3', goal: 'Write a script that converts the temperatures file to Fahrenheit, and a README that explains how to run it.', files: { 'temps.txt': TEMPS },
    clarify: { deliverable: 'convert.py and README.md', constraints: ['python 3 standard library only'], questions: [],
      doneWhen: [{ id: 'c1', kind: 'file', path: 'convert.py', contains: 'def ' }, { id: 'c2', kind: 'file', path: 'README.md', contains: 'python3 convert.py' },
        { id: 'c3', kind: 'judge', question: 'Does README.md explain how to run convert.py on temps.txt?', paths: ['README.md'] }] },
    plan: { parts: [
      { id: 'p1', title: 'Converter script', kind: 'code', brief: 'Write convert.py: read a file of Celsius numbers, print Fahrenheit, one per line.', dependsOn: [], checks: ['c1'] },
      { id: 'p2', title: 'README', kind: 'doc', brief: 'Write README.md: how to run convert.py on temps.txt with python3.', dependsOn: ['p1'], checks: ['c2', 'c3'] },
    ] },
    judge: { 'Does README.md explain how to run convert.py on temps.txt?': ['convert.py', 'temps.txt'] },
    correct: {
      p1: { 'convert.py': 'import sys\n\ndef to_f(c):\n    return c * 9 / 5 + 32\n\nfor line in open(sys.argv[1]):\n    print(to_f(float(line)))\n' },
      p2: { 'README.md': '# Convert\n\nRun `python3 convert.py temps.txt` — prints Fahrenheit per line.\n' },
    },
    flawed: { p1: { 'convert.py': 'import sys\nfor line in open(sys.argv[1]): print(float(line) * 9 / 5 + 32)\n' }, p2: { 'README.md': '# Convert\n' } },
  },
];

/** Who stumbles where: `${goal}:${part}:${body}` → tries that are flawed (1-based). Same flaw count in both modes (parity). */
export type FlawTable = Readonly<Record<string, readonly number[]>>;

export interface SimWorld {
  readonly ports: CopilotPorts;
  readonly dir: string;
  readonly runParts: { body: CopilotBodyId; part: string; attempt: number; via: string; brief: string; session: string | null }[];
  readonly cards: HumanCard[];
  readonly outcomes: OutcomeRow[];
}

/** The wire lines a body really prints for one write — normalized by the mission door's parser (no body-specific code downstream). */
function wireLines(body: CopilotBodyId, file: string, reply: string): string[] {
  if (body === 'claude') return [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-s1' }),
    JSON.stringify({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'Write' } }),
    JSON.stringify({ type: 'tool_result', name: 'Write', content: `wrote ${file}` }),
    JSON.stringify({ type: 'result', subtype: 'success', result: reply }),
  ];
  if (body === 'codex') return [
    JSON.stringify({ type: 'thread.started', thread_id: 'codex-t1' }),
    JSON.stringify({ kind: 'tool', name: 'apply_patch', phase: 'start', summary: file }),
    JSON.stringify({ kind: 'tool', name: 'apply_patch', phase: 'end' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message' }, text: reply }),
  ];
  // agy ACP hand events (src/acp/acp-hand-runner.ts shape)
  return [
    JSON.stringify({ kind: 'tool', name: 'fs/write_text_file', phase: 'start', summary: file }),
    JSON.stringify({ kind: 'tool', name: 'fs/write_text_file', phase: 'end' }),
    JSON.stringify({ type: 'agent_message_chunk', text: reply }),
  ];
}

export function createSimWorld(root: string, goal: SimGoal, policy: CopilotPolicy, opts: {
  readonly flaws?: FlawTable; readonly supply?: Partial<Record<CopilotBodyId, number | null>>;
  readonly answer?: (card: HumanCard) => Readonly<Record<string, string>> | null;
  /** Bodies whose structured adapter is «missing» — they run over the PTY fallback (receipt.via = pty). */
  readonly ptyOnly?: readonly CopilotBodyId[];
} = {}): SimWorld {
  const dir = join(root, goal.id);
  mkdirSync(dir, { recursive: true });
  for (const [p, t] of Object.entries(goal.files)) writeFileSync(join(dir, p), t);
  const stateRoot = join(root, 'state');
  const runParts: SimWorld['runParts'] = [];
  const cards: HumanCard[] = [];
  const outcomes: OutcomeRow[] = [];
  const brain = async (system: string, user: string): Promise<string> => {
    if (system.startsWith('You check an artifact')) {
      const q = /Question: (.+)/.exec(user)?.[1] ?? '';
      const need = goal.judge[q] ?? [];
      const firstFile = user.split('\n--- ').slice(1)[0] ?? '';
      const yes = need.every((w) => firstFile.toLowerCase().includes(w.toLowerCase()));
      return JSON.stringify({ yes, why: yes ? 'every item present in the file' : `missing one of ${need.join(', ')}` });
    }
    if (system.startsWith('You turn a goal')) return JSON.stringify(goal.clarify);
    return JSON.stringify(goal.plan);
  };
  const ports: CopilotPorts = {
    policy,
    llm: brain,
    world: (w) => folderWorld(w, policy),
    supply: async () => opts.supply ?? {},
    outcomes: () => outcomes,
    recordOutcomes: (rows) => { outcomes.push(...rows); },
    snapshot: (w) => folderSnapshot(w, policy),
    readText: folderReadText,
    runCommand: folderRunCommand,
    preview: (w, p, run) => folderPreview(stateRoot, w, p, run),
    askHuman: async (card, onRaised) => {
      cards.push(card);
      const id = `card-${cards.length}`;
      onRaised(id);
      const a = opts.answer?.(card) ?? null;
      return a ? { answered: true, card: id, answers: a } : { answered: false, card: id, answers: {} };
    },
    runPart: async (req: PartRunRequest, onEvent: (e: WorkerEvent) => void): Promise<PartRunResult> => {
      const key = `${goal.id}:${req.part.id}:${req.body}`;
      const flawed = (opts.flaws?.[key] ?? []).includes(req.attempt);
      const files = (flawed ? goal.flawed[req.part.id] : goal.correct[req.part.id]) ?? {};
      runParts.push({ body: req.body, part: req.part.id, attempt: req.attempt, via: req.via, brief: req.brief, session: req.session });
      const reply = `done — wrote ${Object.keys(files).join(', ')}`;
      const via = (opts.ptyOnly ?? []).includes(req.body) ? 'pty' as const : req.via;
      for (const [p, t] of Object.entries(files)) {
        writeFileSync(join(req.workdir, p), t);
        if (req.body === 'elanous') {
          onEvent({ kind: 'tool', name: 'Write', phase: 'start', summary: p });
          onEvent({ kind: 'tool', name: 'Write', phase: 'end', ok: true });
        } else if (via === 'pty') {
          onEvent({ kind: 'output', stream: 'stdout', text: `› wrote ${p}` });
        } else {
          let state: import('../../../worker/contract.js').WorkerState = 'working';
          for (const line of wireLines(req.body, p, reply)) {
            for (const e of parseMissionStreamWorkerEvents(line, 'stdout', state)) { if (e.kind === 'state') state = e.state; onEvent(e); }
          }
        }
      }
      return { ended: 'ok', via, text: reply, turns: 2, asks: [], session: `${req.body}-${req.part.id}` };
    },
  };
  return { ports, dir, runParts, cards, outcomes };
}
