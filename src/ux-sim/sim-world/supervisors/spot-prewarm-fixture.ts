// Synthetic repository; real Git, Bun installer, launcher and image scripts execute locally.
// No network, cloud, credentials, daemon, or lifecycle ownership is exercised by this scene.
export const prewarmSeed = `
mkdir -p seed/bin seed/fixture-typescript/bin
printf '%s' '{"name":"prewarm-sim","dependencies":{"typescript":"file:./fixture-typescript"}}' > seed/package.json
printf '%s' '{"name":"typescript","version":"0.0.0","bin":{"tsc":"bin/tsc"}}' > seed/fixture-typescript/package.json
printf '#!/usr/bin/env bun\\nconsole.log("synthetic compiler");\\n' > seed/fixture-typescript/bin/tsc
chmod +x seed/fixture-typescript/bin/tsc
printf 'console.log("synthetic eln");\\n' > seed/bin/elanous.mjs
bun --version > seed/.bun-version
(cd seed && bun install)
printf 'node_modules/\\n' > seed/.gitignore
git -C seed add .
`;
