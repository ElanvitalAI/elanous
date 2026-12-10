import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { parseStageSlotsPolicy, planStageCap, queueAgeMinutes, type StageSignal } from "../../../kit/stage-slots/index.js";
import { judgeUnknownSignal } from "./signal-unknown-is-alarm.js";

const HELD_CAP = 4;
const FRESH_WAIT = 1;

function policy() {
  const doc = parseYaml(readFileSync(new URL("../../../../graphs/policies/stage-slots.yaml", import.meta.url), "utf8"));
  const parsed = parseStageSlotsPolicy(doc).stages.land;
  if (!parsed) throw new Error("land stage policy missing");
  return parsed;
}

function signal(at: number, waiting: number): StageSignal {
  return { at, stage: "land", waiting, cap: HELD_CAP, done: FRESH_WAIT, refused: {} };
}

describe("SIGNAL-UNKNOWN-IS-ALARM-1", () => {
  const land = policy();
  const sampleAge = queueAgeMinutes(Date.parse("1970-01-01T00:01:00.000Z"), "1970-01-01T00:00:00.000Z")[0] ?? land.cooldownMin;
  const minuteMs = (Date.parse("1970-01-01T00:01:00.000Z") - Date.parse("1970-01-01T00:00:00.000Z")) / sampleAge;

  test("baseline: planStageCap only holds the last cap when the signal is older than the policy", () => {
    const now = land.silence.incidentAfterMin * minuteMs * land.silence.incidentAfterMin;
    const plan = planStageCap({
      now,
      stage: "land",
      policy: land,
      signals: [signal(now - land.silence.incidentAfterMin * minuteMs * 2, HELD_CAP)],
      current: HELD_CAP,
      lastChangeAt: now - land.silence.incidentAfterMin * minuteMs * 3,
      laneRoom: land.start,
      ghShareLeft: 1,
    });
    expect(plan.blocked).toBe("no-signal");
    expect(plan.cap).toBe(HELD_CAP);
    expect("alarm" in plan).toBe(false);
  });

  test("an unknown signal past the policy age is an alarm and the held cap stays", () => {
    const now = land.silence.incidentAfterMin * minuteMs * land.silence.incidentAfterMin;
    const ageMin = land.signalMaxAgeMin * 2;
    const ageMs = ageMin * minuteMs;
    const judged = judgeUnknownSignal({
      now,
      stage: "land",
      policy: land,
      signals: [signal(now - ageMs, HELD_CAP)],
      current: HELD_CAP,
      lastChangeAt: now - ageMs,
      laneRoom: land.start,
      ghShareLeft: 1,
    });
    expect(judged.plan.blocked).toBe("no-signal");
    expect(judged.plan.cap).toBe(HELD_CAP);
    expect(judged.alarm).toEqual({
      stage: "land",
      kind: "unknown-signal",
      ageMin,
      heldCap: HELD_CAP,
    });
  });

  test("a missing signal is the same alarm, with no age", () => {
    const now = land.silence.incidentAfterMin * minuteMs * land.silence.incidentAfterMin;
    const judged = judgeUnknownSignal({
      now,
      stage: "land",
      policy: land,
      signals: [],
      current: HELD_CAP,
      lastChangeAt: null,
      laneRoom: land.start,
      ghShareLeft: 1,
    });
    expect(judged.alarm?.kind).toBe("unknown-signal");
    expect(judged.alarm?.ageMin).toBeNull();
    expect(judged.plan.cap).toBe(Math.max(HELD_CAP, land.start));
  });

  test("a fresh signal keeps the planner result and raises no alarm", () => {
    const now = land.silence.incidentAfterMin * minuteMs * land.silence.incidentAfterMin;
    const fresh = judgeUnknownSignal({
      now,
      stage: "land",
      policy: land,
      signals: [signal(now - minuteMs, FRESH_WAIT)],
      current: land.start,
      lastChangeAt: now - land.silence.incidentAfterMin * minuteMs,
      laneRoom: land.start,
      ghShareLeft: 1,
    });
    expect(fresh.alarm).toBeNull();
    expect(fresh.plan.blocked).not.toBe("no-signal");
  });

  test("an out-of-contract stage keeps the same planner result", () => {
    const now = land.silence.incidentAfterMin * minuteMs * land.silence.incidentAfterMin;
    const row = signal(now - minuteMs, HELD_CAP);
    const outside = judgeUnknownSignal({
      now,
      stage: "author",
      policy: land,
      signals: [row],
      current: land.start,
      lastChangeAt: null,
      laneRoom: land.start,
      ghShareLeft: null,
    });
    const plain = planStageCap({
      now,
      stage: "author",
      policy: land,
      signals: [row],
      current: land.start,
      lastChangeAt: null,
      laneRoom: land.start,
      ghShareLeft: null,
    });
    expect(outside.alarm).toBeNull();
    expect(outside.plan.cap).toBe(plain.cap);
    expect(outside.plan.blocked).toBe(plain.blocked);
  });
});
