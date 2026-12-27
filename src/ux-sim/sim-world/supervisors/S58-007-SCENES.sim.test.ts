import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simWorldScenarios } from "./S58-007-SCENES.js";

test("repaired finding scenes stay green", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), "land-repair-51664-scenes-"));
  try {
    const scene = simWorldScenarios.find(candidate => candidate.id === "S58-007-SCENES");
    expect(scene).toBeDefined();
    expect(await scene!.run({ universeRoot, seed: 1, engine: "graph", recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
