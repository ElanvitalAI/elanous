// Kept independent of the routing stack so help text can load during cyclic imports.
// Kept in a file that imports nothing: get.ts reads this list while it loads, and route.ts can still be loading then (route.ts → its probe stack → get.ts).
// On 12-26 `eln mission status` ended with «Cannot access ROUTE_PURPOSES before initialization».
export const ROUTE_PURPOSES = ['pregate', 'cheap-check', 'full-gate', 'tsc', 'test-run', 'ta-launch', 'hand-placement', 'review', 'burst'] as const;
