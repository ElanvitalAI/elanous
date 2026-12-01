// SIM-WORLD supervisors · ELS-AGENT-STATUS-ICONS-CUSTOM (0.4.8 P1 · UX)
// Proves the 7 fixed agent status keys, single shared blink clock for `working`,
// and `federation.yaml` `agents.statusIcons` customization with unknown-key rejection across 5 seeds.
import {
  AGENT_STATUS_KEYS,
  agentStatusFromSeatState,
  parseFederationStatusIconsYaml,
  renderAgentStatusIcon,
  SharedBlinkClock,
} from '../../../els/status-icons.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsAgentStatusIconsCustom(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  if (AGENT_STATUS_KEYS.length !== 7) {
    return fail('expected-7-fixed-status-keys', { count: AGENT_STATUS_KEYS.length });
  }

  const fedYaml = `
agents:
  statusIcons:
    working: ["⚡", "✨"]
    needs-you: "🙋"
    idle: "💤"
    unknown-s${seed}: "🚫"
`;
  const parsed = parseFederationStatusIconsYaml(fedYaml);
  if (parsed.warnings.length !== 1 || !parsed.warnings[0]!.includes(`unknown-s${seed}`)) {
    return fail('unknown-key-warning-missing', parsed);
  }

  const clock = new SharedBlinkClock(600, () => () => {}); // 출처: ELS-AGENT-STATUS-ICONS-CUSTOM single blink timer
  const phases: number[] = [];
  const unsub1 = clock.subscribe((p) => phases.push(p), true);
  const unsub2 = clock.subscribe(() => {}, true);

  if (clock.activeTimerCount() !== 1) {
    unsub1();
    unsub2();
    clock.dispose();
    return fail('expected-single-shared-blink-timer', { timers: clock.activeTimerCount() });
  }

  const f0 = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', true), parsed.icons, clock.phase());
  clock.advance();
  const f1 = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', true), parsed.icons, clock.phase());
  const needsYou = renderAgentStatusIcon(agentStatusFromSeatState('WAITING_APPROVAL', true), parsed.icons, clock.phase());
  const offline = renderAgentStatusIcon(agentStatusFromSeatState('WORKING', false), parsed.icons, clock.phase());

  unsub1();
  unsub2();
  clock.dispose();

  if (f0 !== '⚡' || f1 !== '✨' || needsYou !== '🙋' || offline !== '⚫' || clock.activeTimerCount() !== 0) {
    return fail('status-icon-render-mismatch', { f0, f1, needsYou, offline, timers: clock.activeTimerCount() });
  }

  ctx.recorder.event('sup:els-agent-status-icons-custom', {
    seed,
    engine: ctx.engine,
    keys: AGENT_STATUS_KEYS.length,
    blinkFrames: [f0, f1],
    warnings: parsed.warnings.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-AGENT-STATUS-ICONS-CUSTOM',
    title: 'ELS-AGENT-STATUS-ICONS-CUSTOM: 7 fixed status icons, single-timer working blink, and federation.yaml customization across 5 seeds',
    run: sceneElsAgentStatusIconsCustom,
  },
];
