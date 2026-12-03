import { expect, test } from "bun:test";
import { parseHerdrPaneList, parsePaneSeatMap, parseHumanPaneIds, parseWorkedAt, parseContextPercent }
  from "./tab-utilization-observation.js";

test("simulates structured Herdr pane inventory including remote unknown rows", () => {
  expect(parseHerdrPaneList(JSON.stringify({ result: { panes: [
    { pane_id: "w2:p9", agent_status: "unknown", terminal_title: "MVP-B", cwd: "/repo" },
    { pane_id: "w2:p1", agent_status: "idle", terminal_title: "OP" },
  ] } }))).toMatchObject([
    { paneId: "w2:p9", agentStatus: "unknown", terminalTitle: "MVP-B" },
    { paneId: "w2:p1", agentStatus: "idle", terminalTitle: "OP" },
  ]);
});

test("malformed Herdr inventory fails closed instead of silently losing panes", () => {
  expect(() => parseHerdrPaneList('{"result":{"panes":[{"agent_status":"unknown"}]}}')).toThrow();
  expect(() => parseHerdrPaneList('{"result":{"panes":null}}')).toThrow();
  expect(() => parseHerdrPaneList('{"result":{"panes":[{"pane_id":"w1:p1","context_percent":-1}]}}'))
    .toThrow("invalid context percent");
});

test("seat and human pane maps preserve exact Herdr pane IDs", () => {
  expect(parsePaneSeatMap("MVP-B w2:p9\nUX w2:p5\n# comment")).toEqual({ "w2:p9": "MVP-B", "w2:p5": "UX" });
  expect([...parseHumanPaneIds("# comment\nw2:p1 OP\nw2:p3 personal")]).toEqual(["w2:p1", "w2:p3"]);
});

test("conflicting seat rows fail before a protected pane can be read", () => {
  expect(() => parsePaneSeatMap("OP w1:p1\nMVP-B w1:p1")).toThrow("conflicting seat map");
  expect(() => parsePaneSeatMap("OP w1:p1,\nMVP-B w1:p1")).toThrow("invalid seat pane map row");
  expect(() => parseHumanPaneIds("human-pane w1:p1")).toThrow("invalid human pane id");
});

test("simulates Worked-for clock rollover and reads context utilization without inventing missing metrics", () => {
  const now = new Date(2026, 10, 12, 0, 10, 0);
  const workedAt = parseWorkedAt("Worked for • 11:50 PM", now);
  expect(workedAt?.getTime()).toBe(new Date(2026, 10, 11, 23, 50, 0).getTime());
  expect(parseContextPercent("Context window: 78% used")).toBe(78);
  expect(parseContextPercent("Context 55%")).toBe(55);
  expect(parseContextPercent("Context 15%\nold output\nContext 99%")).toBe(99);
  expect(parseContextPercent("Context 15%\nold output\n99% context")).toBe(99);
  expect(parseContextPercent("Context 15%\nold output\nContext 120%")).toBeUndefined();
  expect(parseContextPercent("-1% context")).toBeUndefined();
  expect(parseContextPercent("Context 15%\n-1% context")).toBeUndefined();
  expect(parseContextPercent("no context metric here")).toBeUndefined();
});
