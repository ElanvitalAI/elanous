/**
 * SIGNAL-UNKNOWN-IS-ALARM-1 — a supervisor signal that is unknown past the
 * policy age is an alarm. The existing stage planner only holds the last cap
 * (`blocked: "no-signal"`). This names that hold as an alarm without changing
 * the cap the planner already chose.
 */
import { planStageCap, queueAgeMinutes, type Stage, type StageCapPlan, type StageCapPolicy, type StageSignal } from "../../../kit/stage-slots/index.js";

export interface SignalAlarm {
  readonly stage: Stage;
  readonly kind: "unknown-signal";
  /** Minutes since the last signal · null when there is no signal at all. */
  readonly ageMin: number | null;
  readonly heldCap: number;
}

export interface SignalAlarmResult {
  readonly plan: StageCapPlan;
  readonly alarm: SignalAlarm | null;
}

export function judgeUnknownSignal(input: {
  now: number;
  stage: Stage;
  policy: StageCapPolicy;
  signals: readonly StageSignal[];
  current: number | null;
  lastChangeAt: number | null;
  laneRoom: number;
  ghShareLeft: number | null;
}): SignalAlarmResult {
  const plan = planStageCap({
    now: input.now,
    stage: input.stage,
    policy: input.policy,
    signals: input.signals,
    current: input.current,
    lastChangeAt: input.lastChangeAt,
    laneRoom: input.laneRoom,
    ghShareLeft: input.ghShareLeft,
  });
  if (plan.blocked !== "no-signal") return { plan, alarm: null };
  const latest = input.signals.at(-1);
  const ageMin = latest === undefined ? null : queueAgeMinutes(input.now, new Date(latest.at).toISOString())[0] ?? null;
  return {
    plan,
    alarm: {
      stage: input.stage,
      kind: "unknown-signal",
      ageMin,
      heldCap: plan.cap,
    },
  };
}
