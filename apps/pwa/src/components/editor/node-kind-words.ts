// The name a person reads for a node kind; the kind itself stays in the graph file and in the hover text.
const NAMES: Readonly<Record<string, string>> = {
  prompt: 'Ask AI', bash: 'Run a command', skill: 'Skill', cft: 'Analysis method', approval: 'Get approval', if: 'Condition',
  switch: 'Split paths', iteration: 'Repeat', classify: 'Sort by kind', extract: 'Pull out', set: 'Set a value', filter: 'Filter out',
  template: 'Text pattern', http: 'Web request', showroom: 'Showroom', task: 'To-do', scheduleTrigger: 'Start on time',
  webhookTrigger: 'Start by webhook', discordTrigger: 'Start in Discord', telegramTrigger: 'Start in Telegram',
  manualTrigger: 'Start by hand', chatTrigger: 'Start in chat', subworkflow: 'Another Weave', knowledge: 'Knowledge',
  agent: 'AI agent', gate: 'Checkpoint', git: 'Code history', judge: 'Judge', observe: 'Look', hitl: 'Ask a person',
  subgraph: 'Inner graph', capability: 'Ability', memory: 'Remember', decision: 'Decide', 'perceive:av': 'See and hear',
};

/** An unknown (plugin) kind keeps its own name. */
export function nodeKindName(kind: string, t: (words: string) => string): string {
  return Object.hasOwn(NAMES, kind) ? t(NAMES[kind]!) : kind;
}
