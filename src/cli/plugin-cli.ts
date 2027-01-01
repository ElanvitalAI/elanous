import type { Command } from 'commander';
import { studioInstallSummary } from '../kit/studio-measures/installs.js';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { userConfigPath } from '../user-config.js';
import { debug, redactSecretText } from '../debug/log.js';
import { addMarket, codexPluginPackagePath, ensureInternalMarketIndex, listMarkets, MarketFetchError, updateMarket } from '../plugins/install/market-fetch.js';
import { listAvailableMarketPlugins } from '../plugins/install/market-list.js';
import { readCodexPluginList } from '../acp/codex-plugins.js';
import { emitDecision } from '../live/detail-switch.js';
import { OFFICIAL_INDEX_KEYS } from '../market/official-keys.js';
import { registerTemplateMarketCommands } from '../market/template-cli.js';
import { installPlugin, keptFiles, listInstalledPlugins, PluginInstallError, removePlugin, type InstallEvent } from '../plugins/install/plugin-install.js';
import { runBundledPluginScenes } from '../plugins/install/plugin-scenes.js';
import { credentialStatus, setPluginCredentials } from '../plugins/install/plugin-credentials.js';
import { makePlugin } from '../plugins/maker/plugin-maker.js';
import { registerStandaloneLogSink } from '../domains/standalone-log-sink.js';
import { addAndInstallNode } from '../plugins/maker/node-install.js';
import { readClaudePackageLedger } from '../plugins/adapters/claude-package.js';
import { mayUseStudio } from '../members/studio-access.js';
import { loadPluginManifestFromDir } from '../plugins/core/manifest.js';
import {
  buildPluginCard,
  buildPluginProofBundle,
  runPluginSelfTest,
  verifyPluginPackage,
} from '../plugins/core/plugin-inspect-verify.js';
import { PluginTrustStore } from '../plugins/core/trust-store.js';
import { listNodeKinds } from '../graph-kinds/registry.js';
import { completePluginGroundingInstall, preparePluginGroundingInstall, type GroundablePlugin } from '../plugins/install/plugin-grounding.js';

// Built-in jobs remain installed for runtime use, but are not user-facing plugins.
const INTERNAL_JOBS = new Set(['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup']);

function keys(): ReadonlyArray<{ keyId: string; publicKey: string }> {
  const configPath = userConfigPath();
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) as { market?: { trustedKeys?: unknown } } : {};
  const additional = config.market?.trustedKeys;
  if (additional === undefined) return OFFICIAL_INDEX_KEYS;
  if (!Array.isArray(additional) || !additional.every(key => key && typeof key.keyId === 'string' && typeof key.publicKey === 'string')) {
    throw new PluginInstallError('io', 'invalid trusted keys configuration');
  }
  return [...OFFICIAL_INDEX_KEYS, ...additional];
}

async function askConsent(capabilities: string[], json: boolean): Promise<boolean> {
  if (!stdin.isTTY) return false;
  const prompt = createInterface({ input: stdin, output: json ? stderr : stdout, terminal: true });
  try {
    const answer = await prompt.question(`Plugin permissions: ${capabilities.join(', ')}\nAllow? [y/N] `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

function groundablePlugin(agent: 'claude' | 'codex', name: string, marketplace: string, source: string, packagePath: string): GroundablePlugin | undefined {
  try {
    const manifest = loadPluginManifestFromDir(packagePath, { id: name }).manifest;
    const nodes = manifest.contributes.nodes ?? [];
    if (!nodes.length) return undefined;
    const skills = (manifest.contributes.skills ?? []).map(skill => skill.name ?? skill.id ?? '').filter(Boolean);
    const capabilities = [...new Set([manifest.description ?? '', ...skills, ...nodes].filter(Boolean))];
    const stableId = `${agent}-${createHash('sha256').update(`${marketplace}@${name}`).digest('hex').slice(0, 12)}`;
    return { id: stableId, agent, name: manifest.id, marketplace, source, packagePath, capabilities, argNodePaths: nodes };
  } catch { return undefined; }
}

async function installedGroundingInventory(): Promise<GroundablePlugin[]> {
  const candidates: GroundablePlugin[] = [];
  try {
    const response = await readCodexPluginList() as { marketplaces?: Array<{ name?: unknown; plugins?: Array<Record<string, unknown>> }> };
    if (!Array.isArray(response.marketplaces)) throw new Error('Codex marketplace inventory is malformed');
    for (const market of response.marketplaces ?? []) {
      if (typeof market.name !== 'string') continue;
      for (const item of market.plugins ?? []) {
        if (item.installed !== true || typeof item.name !== 'string') continue;
        if (typeof item.availability === 'string' && item.availability.toUpperCase() !== 'AVAILABLE') continue;
        try {
          const packagePath = codexPluginPackagePath(response, item.name, market.name);
          const candidate = groundablePlugin('codex', item.name, market.name, 'Codex host-installed marketplace package', packagePath);
          if (candidate) candidates.push(candidate);
        } catch { /* damaged or unavailable host package stays out of the approval list */ }
      }
    }
  } catch (error) { throw new Error('Codex host plugin inventory is unavailable', { cause: error }); }
  try {
    const ledger = readClaudePackageLedger();
    if (ledger.status !== 'ok') throw new Error('Claude host plugin inventory is unavailable');
    for (const item of ledger.packages) {
      if (!existsSync(item.installPath) || item.installPath === '없다') continue;
      const candidate = groundablePlugin('claude', item.plugin, item.marketplace, `Claude host-installed marketplace ${item.marketplace}`, item.installPath);
      if (candidate) candidates.push(candidate);
    }
  } catch (error) { throw new Error('Claude host plugin inventory is unavailable', { cause: error }); }
  return candidates;
}

function outputEvent(event: InstallEvent, json: boolean, nodeCount: { value: number }): void {
  // Connector field names are useful; values and secret-field metadata are not needed here.
  const safe = event.event === 'credentials'
    ? { event: 'credentials', connectors: event.connectors.map(({ id, fields }) => ({ id, fields: fields.map(({ name }) => name) })) }
    : event;
  debug.log('plugin.cli', event.event, { event: event.event });
  if (event.event === 'registered') nodeCount.value = event.nodes.length;
  if (json) stdout.write(JSON.stringify(safe) + '\n');
  else if (event.event === 'credentials') {
    if (event.connectors.length) console.log(`Connectors: ${event.connectors.map(connector => connector.id).join(', ')} — configure via elanous connector settings (no secrets requested here)`);
  } else if (event.event === 'done') console.log(`Installed ${event.plugin}@${event.version} (${nodeCount.value} nodes)`);
  else if (event.event === 'consent' && event.required) console.log(`Permissions: ${event.capabilities.join(', ')}`);
}

/** Only our own install/market errors carry a cause (fixed wording that may name the user's own spec); URLs and secrets are masked; any other error stays generic. */
function safeCause(error: unknown): string {
  if (!(error instanceof PluginInstallError || error instanceof MarketFetchError)) return 'unexpected error';
  return redactSecretText(error.message.replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]'));
}

export async function runPluginMake(request: string, opts: { name?: string; dir?: string; draftFile?: string; run?: boolean; marketBundleDir?: string; input?: string; json?: boolean } = {}): Promise<void> {
  try {
    await registerStandaloneLogSink('cli');
    const result = await makePlugin({ request, name: opts.name, parentDir: opts.dir, draftFile: opts.draftFile, run: opts.run, marketBundleDir: opts.marketBundleDir,
      ...(opts.input === undefined ? {} : { input: JSON.parse(opts.input) as unknown }) });
    debug.flush();
    if (opts.json) stdout.write(JSON.stringify(result) + '\n');
    else {
      console.log(`뼈대 ${result.timings.scaffold}ms · 작성 ${result.timings.write}ms`);
      console.log(`검증 오류 ${result.errors.length} · ${result.timings.validate}ms${result.timings.repair === undefined ? '' : ` · 수리 ${result.timings.repair}ms`}`);
      console.log(`설치 ${result.status === 'draft' || result.timings.install === 0 ? '미실행' : result.status === 'failed' && result.timings.run === undefined ? '실패' : '완료'} · ${result.timings.install}ms (${result.dir})`);
      if (result.status === 'draft') console.log('연구 초안만 생성됨 — 요청 처리 단계 구현 후 별도로 검증·설치 필요');
      if (result.marketBundle) console.log(`마켓 꾸러미 ${result.marketBundle.path} · ${result.marketBundle.signature} · 게시 안 함`);
      if (opts.run) console.log(`실행 ${result.runStatus ?? '미실행'} · ${result.timings.run ?? 0}ms`);
      for (const error of result.errors) console.error(error);
    }
    if (result.status === 'failed') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (opts.json) stdout.write(JSON.stringify({ status: 'failed', errors: [message] }) + '\n');
    else console.error(`plugin make failed: ${message}`);
    process.exitCode = 1;
  }
}

export function registerPluginCommands(program: Command, deps: {
  readOrgRegistry?: typeof import('../org/org-registry.js').readOrgRegistry;
} = {}): void {
  const plugin = program.command('plugin').description('Install and manage Elanous plugins');
  plugin.command('map').description('Generate the organization chart from registered instances')
    .requiredOption('--org', 'Show organization authority levels')
    .option('--json', 'Print organization cells and diagnostics as JSON')
    .option('--lint-doc <path>', 'Check organization cell markers in a Markdown document')
    .action(async (opts: { json?: boolean; lintDoc?: string }) => {
      try {
        const { buildOrgChart, loadOrgPolicy, renderOrgChart } = await import('../org/org-chart.js');
        const readRegistry = deps.readOrgRegistry ?? (await import('../org/org-registry.js')).readOrgRegistry;
        const snapshot = await readRegistry(elanousStateRoot());
        const doc = opts.lintDoc === undefined ? '' : readFileSync(opts.lintDoc, 'utf8');
        const chart = buildOrgChart(snapshot, loadOrgPolicy(), doc);
        if (opts.json) stdout.write(JSON.stringify(chart) + '\n');
        else {
          console.log(renderOrgChart(chart));
          for (const finding of chart.diagnostics) {
            console.error(`${finding.severity} ${finding.code}: ${finding.id}`);
          }
        }
        if (chart.diagnostics.length) process.exitCode = 1;
      } catch (error) {
        console.error(`Organization map failed: ${redactSecretText(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
    });

  plugin.command('ground <capability>').description('Ground a missing ARG capability in installed Claude/Codex marketplaces and raise an approval card')
    .option('--json', 'Print the decision reference as JSON')
    .action(async (capability: string, opts: { json?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const result = await preparePluginGroundingInstall({
          requiredCapabilities: [capability],
          availableCapabilities: listNodeKinds().map(kind => kind.kind),
          inventory: await installedGroundingInventory(),
        }, { stateDir: root });
        if (opts.json) stdout.write(JSON.stringify(result) + '\n');
        else if (result.status === 'approval-required') console.log(`결정 카드 ${result.decisionId} · 후보 ${result.candidateIds.join(', ')} · 선택 뒤 elanous plugin install-approved ${result.decisionId}`);
        else if (result.status === 'already-covered') console.log(`이미 있는 ARG capability: ${capability}`);
        else console.log(`${result.status}: ${result.reason}`);
      } catch {
        if (opts.json) stdout.write(JSON.stringify({ status: 'failed', reason: 'plugin grounding failed' }) + '\n');
        else console.error('plugin grounding failed');
        process.exitCode = 1;
      }
    });
  plugin.command('install-approved <decisionId>').description('Install one plugin selected on an approved grounding card and sync its ARG nodes')
    .option('--json', 'Print the install result as JSON')
    .action(async (decisionId: string, opts: { json?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const result = await completePluginGroundingInstall(decisionId, { root, stateDir: root, inventory: await installedGroundingInventory(), consent: capabilities => askConsent(capabilities, !!opts.json) });
        if (opts.json) stdout.write(JSON.stringify(result) + '\n');
        else if (result.status === 'installed') console.log(`설치 ${result.plugin.name}@${result.plugin.version} · ARG nodes +${result.graph.registered} · errors ${result.graph.errors.length}`);
        else console.log(result.status === 'pending' ? `결정 대기 ${decisionId}` : `취소 ${decisionId}`);
      } catch {
        if (opts.json) stdout.write(JSON.stringify({ status: 'failed', reason: 'approved plugin install failed' }) + '\n');
        else console.error('approved plugin install failed');
        process.exitCode = 1;
      }
    });
  plugin.command('make <request>').description('Write, validate and install a local graph plugin, or generate an uninstalled research draft')
    .option('--name <slug>', 'Local plugin name')
    .option('--dir <parent>', 'Parent directory (default: instance plugins-local)')
    .option('--draft-file <path>', 'Generate an uninstalled research draft with connector and skill definitions')
    .option('--run', 'Run the installed graph (not available for research drafts)')
    .option('--market-bundle-dir <path>', 'Bundle installed plugin for human review; never publish')
    .option('--input <json>', 'JSON input for --run')
    .option('--json', 'Print the result as JSON')
    .action(runPluginMake);
  plugin.command('node').description('Manage plugin workflow nodes')
    .command('add <dir> <request>').description('Write, validate and install a workflow node in a plugin')
    .option('--kind <slug>', 'Workflow node kind')
    .option('--yes', 'Accept requested capabilities')
    .option('--json', 'Print the result as one JSON line')
    .action(async (dir: string, request: string, opts: { kind?: string; yes?: boolean; json?: boolean }) => {
      try {
        const result = await addAndInstallNode({ dir, request, kind: opts.kind, yes: opts.yes,
          deps: { consent: capabilities => askConsent(capabilities, !!opts.json) } });
        if (opts.json) stdout.write(JSON.stringify(result) + '\n');
        else {
          console.log(`작성 ${result.timings.write}ms · 검증 ${result.timings.validate}ms${result.timings.repair === undefined ? '' : ` · 수리 ${result.timings.repair}ms`}`);
          console.log(`설치 ${result.plugin ? '완료' : result.status === 'failed' && result.timings.install === 0 ? '미실행' : '실패'} · ${result.timings.install}ms`);
          console.log(`동기화 ${result.status === 'installed' ? '완료' : result.plugin ? '실패' : '미실행'} · ${result.timings.sync}ms`);
          for (const error of result.errors) console.error(error);
        }
        if (result.status === 'failed') process.exitCode = 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (opts.json) stdout.write(JSON.stringify({ status: 'failed', errors: [message] }) + '\n');
        else console.error(`plugin node add failed: ${message}`);
        process.exitCode = 1;
      }
    });
  plugin.command('add <spec>').description('Install a local path, pinned git plugin or signed market plugin')
    .option('--from-codex', 'Import an installed Codex plugin by name@marketplace')
    .option('--yes', 'Accept requested capabilities')
    .option('--json', 'NDJSON progress events')
    .option('--allow-unsigned', 'Allow unsigned marketplace indices')
    .option('--refresh', 'Refresh the signed marketplace index before installing')
    .action(async (spec: string, opts: { yes?: boolean; json?: boolean; allowUnsigned?: boolean; refresh?: boolean; fromCodex?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const nodeCount = { value: 0 };
        let source = spec;
        if (opts.fromCodex) {
          const match = /^([a-z0-9][a-z0-9-]{1,39})@([a-z0-9][a-z0-9-]{1,39})$/.exec(spec);
          if (!match) throw new PluginInstallError('io', 'Codex import requires name@marketplace');
          source = codexPluginPackagePath(await readCodexPluginList(), match[1]!, match[2]!);
        }
        const installed = await installPlugin(source, {
          root, marketDir: join(root, 'plugins', 'markets'), trustedKeys: keys(),
          yes: opts.yes, allowUnsigned: opts.allowUnsigned, refresh: opts.refresh,
          onEvent: event => outputEvent(event, !!opts.json, nodeCount),
          consent: capabilities => askConsent(capabilities, !!opts.json),
        });
        const sceneReport = runBundledPluginScenes(installed.path);
        if (sceneReport.sceneCount > 0) {
          if (opts.json) {
            stdout.write(`${JSON.stringify({ event: 'sim-verify', pluginId: sceneReport.pluginId, ok: sceneReport.ok, passed: sceneReport.passedCount, total: sceneReport.sceneCount, scenes: sceneReport.scenes })}\n`);
          } else {
            console.log(`sim verify (${sceneReport.pluginId}): ${sceneReport.passedCount}/${sceneReport.sceneCount} bundled scenes green`);
          }
          if (!sceneReport.ok) {
            process.exitCode = 1;
            return;
          }
        }
        emitDecision({ kind: 'ROUTE', what: 'plugin add', reason: 'plugin installed', purpose: 'make plugin available', target: 'plugin host' });
      } catch (error) {
        const reason = error instanceof PluginInstallError ? error.reason : 'io';
        const detail = reason === 'consent-denied' ? 'plugin capabilities require consent' : `plugin installation ${reason} error`;
        const cause = safeCause(error);
        debug.log('plugin.cli', 'failed', { reason, cause }, { level: 'error' });
        emitDecision({ kind: 'ESCALATE', what: 'plugin add', reason, purpose: 'report installation failure', target: 'user' });
        if (opts.json) stdout.write(JSON.stringify({ event: 'failed', reason, detail, ...(reason === 'consent-denied' ? {} : { cause }) }) + '\n');
        else console.error(`plugin add failed: ${detail}${reason === 'consent-denied' ? '' : `: ${cause}`}`);
        process.exitCode = 1;
      }
    });
  const market = plugin.command('market').description('Manage signed plugin marketplaces');
  market.command('internal <name> <enterpriseId>').description('Fetch signed entries from a configured internal HTTPS market for an allowed enterprise')
    .option('--refresh', 'Refresh the signed internal market index')
    .option('--json', 'Print verified knowledge packs and loop bundles as JSON')
    .action(async (name: string, enterpriseId: string, opts: { refresh?: boolean; json?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const result = await ensureInternalMarketIndex(name, enterpriseId, {
          root, marketDir: join(root, 'plugins', 'markets'), refresh: opts.refresh,
        });
        const entries = { name: result.market.name, enterpriseId, sequence: result.index.sequence,
          knowledgePacks: result.index.knowledgePacks ?? [], loopBundles: result.index.loopBundles ?? [] };
        debug.log('plugin.cli', 'market.internal', { name: result.market.name, sequence: result.index.sequence });
        if (opts.json) stdout.write(JSON.stringify(entries) + '\n');
        else console.log(`Fetched internal market ${entries.name} (sequence ${entries.sequence}): ${entries.knowledgePacks.length} knowledge packs, ${entries.loopBundles.length} loop bundles`);
      } catch (error) {
        if (opts.json) stdout.write(JSON.stringify({ event: 'failed', cause: safeCause(error) }) + '\n');
        else console.error(`plugin market internal failed: ${safeCause(error)}`);
        process.exitCode = 1;
      }
    });
  market.command('add <name> <url>').description('Register a marketplace URL')
    .action((name: string, url: string) => {
      try {
        const added = addMarket(name, url);
        debug.log('plugin.cli', 'market.add', { name: added.name });
        console.log(`Added market ${added.name} (${added.url})`);
      } catch (error) {
        console.error(`plugin market add failed: ${safeCause(error)}`);
        process.exitCode = 1;
      }
    });
  market.command('list').description('List configured marketplaces or all available plugins').option('--json', 'JSON array')
    .option('--all', 'List every plugin in every configured signed public market')
    .action(async (opts: { json?: boolean; all?: boolean }) => {
      try {
        if (opts.all) {
          const plugins = await listAvailableMarketPlugins({ root: elanousStateRoot(), marketDir: join(elanousStateRoot(), 'plugins', 'markets') });
          debug.log('plugin.cli', 'market.list.all', { count: plugins.length });
          if (opts.json) stdout.write(JSON.stringify(plugins) + '\n');
          else for (const { market, plugin } of plugins) console.log(`${plugin.name}@${plugin.version} (${market})${plugin.description ? ` — ${plugin.description}` : ''}`);
          return;
        }
        const markets = listMarkets();
        debug.log('plugin.cli', 'market.list', { count: markets.length });
        if (opts.json) stdout.write(JSON.stringify(markets) + '\n');
        else for (const entry of markets) console.log(`${entry.name} (${entry.url})`);
      } catch (error) {
        if (opts.json) stdout.write(JSON.stringify({ event: 'failed', cause: safeCause(error) }) + '\n');
        else console.error(`plugin market list failed: ${safeCause(error)}`);
        process.exitCode = 1;
      }
    });
  market.command('update [name]').description('Refresh signed marketplace indices')
    .action(async (name?: string) => {
      try {
        const markets = listMarkets();
        const selected = name ? markets.filter(entry => entry.name === name) : markets;
        if (!selected.length) throw new Error('market not configured');
        const root = elanousStateRoot();
        for (const entry of selected) {
          try {
            const result = await updateMarket(entry.name, { root, marketDir: join(root, 'plugins', 'markets') });
            debug.log('plugin.cli', 'market.update', { name: result.market.name, sequence: result.index.sequence });
            console.log(`Updated market ${result.market.name} (sequence ${result.index.sequence})`);
          } catch (error) {
            console.error(`plugin market update ${entry.name} failed: ${safeCause(error)}`);
            process.exitCode = 1;
          }
        }
      } catch (error) {
        console.error(`plugin market update failed: ${safeCause(error)}`);
        process.exitCode = 1;
      }
    });
  registerTemplateMarketCommands(market, { trustedKeys: keys });
  plugin.command('studio-installs').description('Show studio install success rates for the last seven days')
    .action(() => {
      try {
        const rows = studioInstallSummary(elanousStateRoot());
        if (!rows.length) console.log('No studio install measurements in the last seven days.');
        for (const row of rows) console.log(`${row.studio}: ${row.successes}/${row.attempts} successful (${(row.successRate * 100).toFixed(1)}%)`);
      } catch {
        console.error('Studio install measurements could not be read.');
        process.exitCode = 1;
      }
    });
  plugin.command('list').description('List installed plugins').option('--json', 'JSON array')
    .action((opts: { json?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const ledgerPath = join(root, 'plugins', 'installed.json');
        const ledger: unknown = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : [];
        if (!Array.isArray(ledger) || !ledger.every(row => row && typeof row.market === 'string' && typeof row.name === 'string' && typeof row.version === 'string')) throw new Error('invalid plugin ledger');
        const registered = new Set(ledger.map((row: { market: string; name: string; version: string }) => `${row.market}/${row.name}/${row.version}`));
        // Built-in jobs remain installed for the runtime, but are not user-facing plugins.
        const installed = listInstalledPlugins(root)
          .filter(item => registered.has(`${item.market}/${item.name}/${item.version}`))
          .filter(item => !INTERNAL_JOBS.has(item.name));
        debug.log('plugin.cli', 'list', { count: installed.length });
        if (opts.json) stdout.write(JSON.stringify(installed) + '\n');
        else for (const item of installed) console.log(`${item.name}@${item.version} (${item.market})${item.installedAt ? ` — installed ${item.installedAt}` : ''}`);
      } catch {
        console.error('plugin list failed: invalid plugin ledger');
        process.exitCode = 1;
      }
    });
  plugin.command('credentials <plugin>').description('Show or update installed plugin credential status')
    .option('--set <NAME=VALUE>', 'Set a declared field', (value: string, values: string[]) => [...values, value], [] as string[])
    .option('--unset <NAME>', 'Remove a declared field', (value: string, values: string[]) => [...values, value], [] as string[])
    .option('--stdin <NAME>', 'Read one credential value from standard input')
    .option('--json', 'JSON status')
    .action(async (name: string, opts: { set: string[]; unset: string[]; stdin?: string; json?: boolean }) => {
      try {
        const root = elanousStateRoot();
        const fields: Record<string, string | null> = Object.create(null);
        for (const assignment of opts.set) {
          const equal = assignment.indexOf('=');
          if (equal < 1) throw new Error('invalid credential assignment');
          fields[assignment.slice(0, equal)] = assignment.slice(equal + 1);
        }
        for (const field of opts.unset) fields[field] = null;
        if (opts.stdin !== undefined) {
          let input = '';
          for await (const chunk of stdin) {
            input += chunk.toString();
            if (input.includes('\n')) break;
          }
          if (!input) throw new Error('credential stdin is empty');
          fields[opts.stdin] = input.split(/\r?\n/, 1)[0]!;
        }
        if (Object.keys(fields).length > 0) {
          setPluginCredentials(name, fields, root);
          debug.log('plugin.credentials', 'set', { plugin: name, fields: Object.keys(fields), count: Object.keys(fields).length });
        }
        const status = credentialStatus(name, root);
        if (opts.json) stdout.write(JSON.stringify(status) + '\n');
        else for (const field of status.fields) console.log(`${field.name}\t${field.env}\t${field.set ? 'set' : 'unset'}`);
        // The web app's PUT reloads MCP clients itself; a CLI write reaches an already-running daemon only after a reload.
        // stderr in both modes, so `--json` stdout stays one JSON line.
        if (Object.keys(fields).length > 0) console.error('A running daemon applies this to plugin MCP servers after `elanous mcp reload` (the web app does it for you).');
      } catch {
        if (opts.json) stdout.write(JSON.stringify({ error: 'plugin credentials failed' }) + '\n');
        else console.error('plugin credentials failed');
        process.exitCode = 1;
      }
    });
  plugin.command('try <id>').description('Verify, install, and activate a plugin in an isolated 3-step sandbox')
    .action(async (id: string) => {
      try {
        const { formatPluginTryReport, tryPluginFirstRun } = await import('../plugins/install/plugin-try.js');
        const result = await tryPluginFirstRun(id);
        console.log(formatPluginTryReport(result));
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(`plugin try failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  plugin.command('remove <name>').description('Remove installed plugin versions')
    .action((name: string) => {
      try {
        const count = removePlugin(name, elanousStateRoot());
        debug.log('plugin.cli', 'remove', { count });
        console.log(`Removed ${count} installation(s) of ${name}`);
        for (const kept of count ? keptFiles(elanousStateRoot()).filter(row => row.name === name) : []) console.log(`The ${kept.files} file(s) you made are kept here: ${kept.folder}`);
      } catch {
        console.error('plugin remove failed');
        process.exitCode = 1;
      }
    });

  const resolvePluginTarget = (target: string): { dir: string; market: string; installedAt?: string } => {
    if (existsSync(target)) return { dir: target, market: 'local' };
    const installed = listInstalledPlugins(elanousStateRoot()).find((item) => item.name === target);
    if (!installed) throw new Error(`plugin not found: ${target}`);
    return { dir: installed.path, market: installed.market, installedAt: installed.installedAt };
  };

  plugin.command('inspect <target>').description('Show the plugin card and proof bundle for an installed plugin or local directory')
    .option('--json', 'Print plugin card and proof bundle as JSON')
    .action((target: string, opts: { json?: boolean }) => {
      try {
        const resolved = resolvePluginTarget(target);
        const inspectOpts = {
          market: resolved.market,
          installedAt: resolved.installedAt,
          trustStore: new PluginTrustStore(),
          trustedKeys: keys(),
        };
        const card = buildPluginCard(resolved.dir, inspectOpts);
        const proof = buildPluginProofBundle(resolved.dir, inspectOpts);
        const studioAccess = card.studio ? mayUseStudio(card.studio.access, {}, card.studio.id) : undefined;
        if (opts.json) stdout.write(JSON.stringify({ card, proof, ...(studioAccess ? { studioAccess } : {}) }) + '\n');
        else {
          console.log(`${card.name}@${card.version} (${card.id}) — publisher: ${card.registrar.publisher} · market: ${card.registrar.market}`);
          console.log(`  trust: ${card.trust.trusted ? 'trusted' : 'untrusted'} (${card.trust.scope}) · scan: ${card.trust.scanLevel} · sig: ${card.signature.status}`);
          console.log(`  permissions: ${card.permissions.map((p) => p.scope.length ? `${p.kind}(${p.scope.join(',')})` : p.kind).join(', ') || 'none'}`);
          console.log(`  triggers: ${card.triggers.activationEvents.join(', ') || 'none'}`);
          if (card.studio) console.log(`  studio: ${card.studio.name.en} · ${studioAccess!.reason} · packs: ${card.studio.packs.join(', ') || 'none'}`);
          console.log(`  integrity: sha256:${proof.integrity.digest.slice(0, 16)}… · sbom files: ${proof.sbom.fileCount}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (opts.json) stdout.write(JSON.stringify({ error: message }) + '\n');
        else console.error(`plugin inspect failed: ${message}`);
        process.exitCode = 1;
      }
    });

  plugin.command('verify <target>').description('Verify declared permissions against code usage, static scan, signature, and sandbox dry-run')
    .option('--require-signature', 'Fail unless a trusted Ed25519 signature verifies')
    .option('--json', 'Print verification result as JSON')
    .action((target: string, opts: { requireSignature?: boolean; json?: boolean }) => {
      try {
        const resolved = resolvePluginTarget(target);
        const result = verifyPluginPackage(resolved.dir, {
          market: resolved.market,
          installedAt: resolved.installedAt,
          trustStore: new PluginTrustStore(),
          trustedKeys: keys(),
          requireSignature: opts.requireSignature,
        });
        if (opts.json) stdout.write(JSON.stringify(result) + '\n');
        else {
          console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.pluginId}@${result.version} · dry-run=${result.sandboxDryRun.ok ? 'ok' : 'denied'} · undeclared=${result.undeclaredUses.length}`);
          for (const reason of result.reasons) console.error(`  - ${reason}`);
        }
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (opts.json) stdout.write(JSON.stringify({ ok: false, error: message }) + '\n');
        else console.error(`plugin verify failed: ${message}`);
        process.exitCode = 1;
      }
    });

  plugin.command('self-test <target>').description('Run capability demonstration self-tests for a plugin')
    .option('--json', 'Print self-test result as JSON')
    .action(async (target: string, opts: { json?: boolean }) => {
      try {
        const resolved = resolvePluginTarget(target);
        const result = await runPluginSelfTest(resolved.dir);
        if (opts.json) stdout.write(JSON.stringify(result) + '\n');
        else {
          console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.pluginId}@${result.version} (${result.passed}/${result.cases.length} passed)`);
          for (const c of result.cases) console.log(`  [${c.ok ? 'ok' : 'fail'}] ${c.id} (${c.capability}): ${c.detail}`);
        }
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (opts.json) stdout.write(JSON.stringify({ ok: false, error: message }) + '\n');
        else console.error(`plugin self-test failed: ${message}`);
        process.exitCode = 1;
      }
    });
}
