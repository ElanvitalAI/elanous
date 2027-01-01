import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join } from 'node:path';
import { readWorldActors, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost, writeHostConfirmed } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEventsWith, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1',
  title: 'Host roles come from the ledger',
  async run(ctx) {
    // Type-check the actual environment statements with the same Bun global types as the project.
    const source = readFileSync(import.meta.path, 'utf8');
    const envStatements = source.match(/^    const env(?:\s*:\s*NodeJS\.ProcessEnv)? = .*\n    delete env\.ELANOUS_CAPSULE_PROD_DISPATCH;/m)?.[0];
    if (!envStatements) return { ok: false, diff: 'CLI environment statements not found' };
    const virtualFile = join(import.meta.dir, '__host_roles_env_typecheck__.ts');
    const text = `const cliState = ''; const cliPolicy = '';\n${envStatements}\n`;
    const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ['bun-types'] };
    const host = ts.createCompilerHost(options);
    const originalRead = host.readFile.bind(host);
    const originalExists = host.fileExists.bind(host);
    host.readFile = path => path === virtualFile ? text : originalRead(path);
    host.fileExists = path => path === virtualFile || originalExists(path);
    const program = ts.createProgram([virtualFile], options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    if (diagnostics.length !== 0) return { ok: false, diff: `CLI environment typecheck failed: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}` };
    const ledgerPath = join(ctx.universeRoot, 'host-roles-c1.jsonl');
    const policyFile = join(ctx.universeRoot, 'host-roles-c1.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { box: { roles: ['test'] }, legacy: { roles: ['gate', 'test'] }, observed: { roles: ['test'] }, registered: { roles: ['gate', 'test'] }, readfirst: { roles: ['gate', 'test'] } } }));
    recordWorldEventsWith(ledgerPath, () => [{ event: 'world-actor', at: new Date().toISOString(), by: 'probe', actor: { id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 } } }]);
    if (writeHost({ op: 'add', host: 'readfirst', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath }).result !== 'applied') return { ok: false, diff: 'readfirst add failed' };
    const registered = writeHost({ op: 'add', host: 'registered', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    if (registered.result !== 'applied') return { ok: false, diff: `registered add: ${registered.result}` };
    const direct = await writeHostConfirmed({ op: 'tag', host: 'registered', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:gate'] }, { ledgerPath, policyFile });
    if (direct.result !== 'applied') return { ok: false, diff: `registered removal: ${direct.result}` };
    const directRoles = readWorldActors(ledgerPath).actors?.find(a => a.host === 'registered')?.meta.roles;
    if (JSON.stringify(directRoles) !== '["test"]') return { ok: false, diff: `registered policy roles lost: ${JSON.stringify(directRoles)}` };
    const badPolicy = join(ctx.universeRoot, 'bad-policy.json');
    writeFileSync(badPolicy, '{broken');
    if (writeHost({ op: 'add', host: 'bad', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath }).result !== 'applied') return { ok: false, diff: 'bad host add failed' };
    const beforeFailure = readResourceLedger(ledgerPath).length;
    let refused = false;
    try { writeHost({ op: 'tag', host: 'bad', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:gate'] }, { ledgerPath, policyFile: badPolicy }); }
    catch (error) { refused = error instanceof Error && error.message.includes('host role policy unreadable'); }
    if (!refused || readResourceLedger(ledgerPath).length !== beforeFailure) return { ok: false, diff: 'unreadable policy did not refuse without writing' };
    // The standalone CLI runs as a synthetic test child, not as a production capsule.
    const cliState = join(ctx.universeRoot, 'cli-state');
    const cliLedger = resourceLedgerPath(cliState);
    const cliPolicy = join(ctx.universeRoot, 'cli-policy.json');
    writeFileSync(cliPolicy, JSON.stringify({ hosts: { 'cli-box': { roles: ['gate', 'test'] } } }));
    if (writeHost({ op: 'add', host: 'cli-box', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: cliLedger }).result !== 'applied') return { ok: false, diff: 'CLI host add failed' };
    const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: cliState, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_POLICY: cliPolicy, ELANOUS_SIM_UNIVERSE: '1' };
    delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
    const cli = spawnElanousSync(['world', 'host', 'tag', 'cli-box', '--remove', 'role:gate', '--by', 'GUARDIAN', '--reason', 'simulation', '--json'], { stateDir: cliState, env, encoding: 'utf8', timeout: 30_000 });
    if (cli.status !== 0) return { ok: false, diff: `standalone host tag failed: ${cli.error?.message ?? cli.stderr}` };
    const cliFacts = resourceFacts({ ledgerPath: cliLedger, policyFile: cliPolicy, fresh: true, allowFallback: false });
    if (JSON.stringify(cliFacts.hosts.find(h => h.host === 'cli-box')?.roles) !== '["test"]') return { ok: false, diff: 'standalone host tag not reflected in fresh read' };
    const added = writeHost({ op: 'add', host: 'box', by: 'GUARDIAN', reason: 'simulation', roles: ['hand'], addTags: ['role:hand'] }, { ledgerPath });
    if (added.result !== 'applied') return { ok: false, diff: `add: ${added.result}` };
    const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    // The previously delivered migration preserves observed host facts while adding file roles.
    const observed = readWorldActors(ledgerPath).actors?.find(a => a.id === 'host:observed');
    if (JSON.stringify([observed?.meta.roles, observed?.meta.ncpu]) !== '[["test"],8]') return { ok: false, diff: `previous observed-host migration regressed: ${JSON.stringify(observed)}` };
    if (JSON.stringify(first.hosts.find(h => h.host === 'box')?.roles) !== '["hand"]') return { ok: false, diff: 'ledger role did not win' };
    const differences = first.warnings.filter(w => w.startsWith('host roles disagree for box:'));
    if (JSON.stringify(differences) !== JSON.stringify(['host roles disagree for box: ledger=["hand"] policy=["test"]'])) return { ok: false, diff: `discrepancy not reported exactly once: ${JSON.stringify(differences)}` };
    const imported = readWorldActors(ledgerPath).actors?.find(a => a.host === 'readfirst');
    if (JSON.stringify(imported?.meta.roles) !== '["gate","test"]') return { ok: false, diff: `registered roles not migrated: ${JSON.stringify(imported?.meta.roles)}` };
    if (JSON.stringify(first.hosts.find(h => h.host === 'registered')?.roles) !== '["test"]') return { ok: false, diff: 'removed registered role restored' };
    const legacy = readWorldActors(ledgerPath).actors?.find(a => a.host === 'legacy');
    if (JSON.stringify(legacy?.meta.roles) !== '["gate","test"]') return { ok: false, diff: `policy roles not migrated: ${JSON.stringify(legacy?.meta.roles)}` };
    const count = readResourceLedger(ledgerPath).length;
    resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (readResourceLedger(ledgerPath).length !== count) return { ok: false, diff: 'migration repeated' };
    const remove = writeHost({ op: 'tag', host: 'legacy', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:gate'] }, { ledgerPath });
    if (remove.result !== 'applied') return { ok: false, diff: `remove: ${remove.result}` };
    const after = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (JSON.stringify(after.hosts.find(h => h.host === 'legacy')?.roles) !== '["test"]') return { ok: false, diff: `fresh read after removal: ${JSON.stringify(after.hosts.find(h => h.host === 'legacy')?.roles)}` };
    return { ok: true };
  },
}];
