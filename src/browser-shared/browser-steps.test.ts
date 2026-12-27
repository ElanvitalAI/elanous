import { describe, expect, test } from "bun:test";
import { runBrowserSteps } from "./browser-steps.js";

describe("runBrowserSteps continuation safety", () => {
  test("stops on out-of-order continuation rather than re-executing a submitted step", async () => {
    const executed: string[] = [];
    const result = await runBrowserSteps(
      [{ verb: "snapshot", args: {} }, { verb: "snapshot", args: {} }, { verb: "click", args: {} }],
      () => true,
      async (step) => {
        executed.push(step.verb);
        return { ok: true, continuedResults: [
        { index: 2, verb: "click", result: { ok: true } },
        { index: 1, verb: "snapshot", result: { ok: true } },
      ] };
      },
    );
    expect(executed).toEqual(["snapshot"]);
    expect(result.ok).toBe(false);
  });
  test("accepts contiguous completed fallback steps without submitting twice", async () => {
    const invoked: number[] = [];
    const steps = ["snapshot", "click", "snapshot", "click"].map(verb => ({ verb, args: {} }));
    const result = await runBrowserSteps(steps, () => true, async (_step, index) => {
      invoked.push(index);
      if (index === 0) return { ok: true, continuedResults: [
        { index: 1, verb: "click", result: { ok: true } },
        { index: 2, verb: "snapshot", result: { ok: true } },
      ] };
      return { ok: true };
    });
    expect(result.ok).toBe(true);
    expect(invoked).toEqual([0, 3]);
  });

  test("halts on malformed continuation rather than replaying the action", async () => {
    const invoked: number[] = [];
    const result = await runBrowserSteps(
      [{ verb: "snapshot", args: {} }, { verb: "click", args: {} }], () => true,
      async (_step, index) => {
        invoked.push(index);
        return { ok: true, continuedResults: { index: 1, verb: "click", result: { ok: true } } };
      },
    );
    expect(result.code).toBe("result-unknown");
    expect(invoked).toEqual([0]);
  });

  test("halts on mismatched continuation verb rather than replaying the action", async () => {
    const invoked: number[] = [];
    const result = await runBrowserSteps(
      [{ verb: "snapshot", args: {} }, { verb: "click", args: {} }], () => true,
      async (_step, index) => {
        invoked.push(index);
        return { ok: true, continuedResults: [{ index: 1, verb: "snapshot", result: { ok: true } }] };
      },
    );
    expect(result.code).toBe("result-unknown");
    expect(invoked).toEqual([0]);
  });
});
