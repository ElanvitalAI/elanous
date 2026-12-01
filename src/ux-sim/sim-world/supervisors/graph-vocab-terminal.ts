// SIM-WORLD supervisors · GRAPH-VOCAB-TERMINAL:
// Verifies YAML-backed terminal alias compilation, graph-level vocab overrides,
// fail-closed unknown alias rejection, and collision rejection.
import {
  TerminalVocabCollisionError,
  compileTerminalVocab,
  resolveTerminalAlias,
} from '../../../graph-runner/terminal-vocab.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const customAlias = `shipped-s${ctx.seed}`;
  const vocab = compileTerminalVocab({
    terminals: {
      success: [customAlias],
    },
  });

  const rCustom = resolveTerminalAlias(customAlias, vocab);
  const rDefault = resolveTerminalAlias('escalate', vocab);
  const rUnknown = resolveTerminalAlias(`unknown-${ctx.seed}`, vocab);

  let collisionRejected = false;
  try {
    compileTerminalVocab({ terminals: { failure: ['pass'] } });
  } catch (err) {
    if (err instanceof TerminalVocabCollisionError) collisionRejected = true;
  }

  const obs = {
    customResolved: rCustom.ok ? `${rCustom.canonical}:${rCustom.source}` : 'err',
    defaultResolved: rDefault.ok ? `${rDefault.canonical}:${rDefault.source}` : 'err',
    unknownCode: rUnknown.ok ? 'ok' : rUnknown.code,
    collisionRejected,
  };
  ctx.recorder.event('sup:graph-vocab-terminal', obs);

  const want = {
    customResolved: 'success:graph_vocab',
    defaultResolved: 'human:policy_default',
    unknownCode: 'unknown_terminal_alias',
    collisionRejected: true,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'graph-vocab-terminal-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-VOCAB-TERMINAL',
    title:
      'Declarative terminal alias vocabulary resolves default and graph-declared aliases and rejects unknown or colliding aliases fail-closed',
    run: runScene,
  },
];
