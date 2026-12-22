// Evaluated before `../index` in cli-maturity.test.ts: importing the CLI entry runs
// applyCliUniverseFlags(), which pins ELANOUS_LLM_MODE=fake for a test instance. The
// test restores this value afterwards so the pin does not leak into later files of the
// same bun process (e.g. rules-contract → heavy-make / remote-host scenes).
export const llmModeBeforeIndex = process.env.ELANOUS_LLM_MODE;
