// CRED-RECIPES — four service setup recipes store values only in the user config directory.
// The scene drives the real setup CLI entry point (src/cli/setup-cli.ts) against a fake user home and a fake git repo in ctx.universeRoot.
// Expected service values are independent literals; nothing read back from the product is reused as the expectation.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSetupCommand } from '../../../cli/setup-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import {
  currentBackendId, getSecretAsync, registerBackend, resetBackendRegistry, setSecretAsync, useBackend,
  type SecretBackend,
} from '../../../nexus/config/secrets/index.js';
import {
  CREDENTIAL_RECIPE_SECRET_IDS, credentialSetupRecipes, runCredentialSetupRecipe,
  type CredentialRecipeReceipt,
} from '../../../setup/credential-recipes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SERVICES = ['grok', 'tailscale', 'github', 'codex'] as const;
/** Independent literals. These are the values the scene supplies, never values read back and reused as the expectation. */
const LITERALS = {
  grok: 'scene-grok-value',
  tailscale: 'scene-tailscale-value',
  github: 'scene-github-value',
  codex: 'scene-codex-value',
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CRED-RECIPES',
    title: 'Four service credential recipes store values only in the user config directory',
    async run(ctx) {
      const user = join(ctx.universeRoot, 'user');
      const repo = join(ctx.universeRoot, 'repo');
      execFileSync('git', ['init', '-q', repo]);
      setElanousConfigDir(user);
      useBackend('file');
      try {
        const recipes = credentialSetupRecipes();
        const recipeNames = recipes.map((recipe) => recipe.service);
        const receipts: CredentialRecipeReceipt[] = [];
        for (const service of SERVICES) {
          const out: string[] = [];
          const exits: number[] = [];
          const program = new Command();
          registerSetupCommand(program, {
            isStdinTty: () => true,
            promptSecret: async () => LITERALS[service],
            out: { log: (line) => out.push(line), error: (line) => out.push(line) },
            setExitCode: (code) => exits.push(code),
          });
          await program.parseAsync(['setup', 'credential-recipes', '--service', service, '--json'], { from: 'user' });
          if (exits[0] !== 0) return simWorldFailure(`setup credential-recipes exited ${exits[0]}`, out.join('\n'));
          receipts.push(JSON.parse(out.join('\n')) as CredentialRecipeReceipt);
        }
        const recipeFile = join(user, 'recipes', 'credentials', 'services.json');
        const recipeText = readFileSync(recipeFile, 'utf8');
        const stored = {
          grok: await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS.grok),
          tailscale: await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS.tailscale),
          github: await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS.github),
          codex: await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS.codex),
        };
        // Backend preservation check: active non-file backend must survive both success and write failure.
        const gcpStore = new Map<string, string>();
        const gcpBackend: SecretBackend = {
          id: 'gcp',
          get: async (id) => gcpStore.get(id),
          set: async (id, value) => { gcpStore.set(id, value); },
          delete: async (id) => gcpStore.delete(id),
          list: async () => [...gcpStore.keys()],
          isAvailable: async () => ({ ok: true }),
        };
        registerBackend(gcpBackend);
        useBackend('gcp');
        await runCredentialSetupRecipe('grok', LITERALS.grok);
        const backendAfterSuccess = currentBackendId();
        await setSecretAsync('scene:after-success', 'scene-follow-ok');
        const failUser = join(ctx.universeRoot, 'write-fail');
        mkdirSync(join(failUser, 'secrets.json'), { recursive: true });
        setElanousConfigDir(failUser);
        let writeFailed = false;
        try {
          await runCredentialSetupRecipe('github', LITERALS.github);
        } catch {
          writeFailed = true;
        }
        const backendAfterFailure = currentBackendId();
        await setSecretAsync('scene:after-failure', 'scene-follow-fail');
        const backendPreserved = backendAfterSuccess === 'gcp'
          && backendAfterFailure === 'gcp'
          && gcpStore.get('scene:after-success') === 'scene-follow-ok'
          && gcpStore.get('scene:after-failure') === 'scene-follow-fail'
          && writeFailed;
        resetBackendRegistry();
        useBackend('file');
        setElanousConfigDir(user);

        // Repair off: the same four recipes refuse to store, so the scene's store check is red.
        const repairOff = join(ctx.universeRoot, 'repair-off');
        setElanousConfigDir(repairOff);
        const offReceipts: CredentialRecipeReceipt[] = [];
        const offStored: string[] = [];
        for (const service of SERVICES) {
          offReceipts.push(await runCredentialSetupRecipe(service, LITERALS[service], { repair: false }));
          if (await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS[service]) === LITERALS[service]) offStored.push(service);
        }
        setElanousConfigDir(user);
        const secretsText = readFileSync(join(user, 'secrets.json'), 'utf8');
        const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' });
        const dirty = execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' });
        const committedValues = SERVICES.filter((service) => tracked.includes(LITERALS[service]) || dirty.includes(LITERALS[service]));
        const recipeLeaks = SERVICES.filter((service) => recipeText.includes(LITERALS[service]));
        const receiptLeaks = SERVICES.filter((service) => JSON.stringify(receipts).includes(LITERALS[service]));
        const outsideUser = !recipeFile.startsWith(user) || !secretsText;
        ctx.recorder.event('cred-recipes', {
          recipes: recipeNames.length,
          stored: SERVICES.filter((service) => stored[service] === LITERALS[service]).length,
          repairOffStored: offStored.length,
          committedValues: committedValues.length,
          recipeLeaks: recipeLeaks.length,
          backendPreserved,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: recipeNames.length, hints: 0, calls: receipts.length, costUsd: 0, timeMs: 0 });
        const fourRecipes = recipeNames.join(',') === SERVICES.join(',');
        const eachStored = SERVICES.every((service) => stored[service] === LITERALS[service] && secretsText.includes(LITERALS[service]));
        const gitClean = tracked === '' && dirty === '' && committedValues.length === 0 && recipeLeaks.length === 0 && receiptLeaks.length === 0 && !outsideUser;
        const repairOffRed = offStored.length === 0 && offReceipts.every((receipt) => receipt.stored === false);
        if (!fourRecipes || !eachStored || !gitClean || !repairOffRed || !backendPreserved) {
          const diff = `recipes=${recipeNames.join(',')} stored=${eachStored} repairOffRed=${repairOffRed} backendPreserved=${backendPreserved} gitValues=${committedValues.length} recipeLeaks=${recipeLeaks.length}`;
          return simWorldFailure(diff, diff);
        }
        return { ok: true };
      } finally {
        resetBackendRegistry();
        resetElanousConfigDir();
      }
    },
  },
];
