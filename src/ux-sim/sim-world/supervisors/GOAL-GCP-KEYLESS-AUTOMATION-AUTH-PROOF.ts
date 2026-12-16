// GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF (0.4.18 P0 · 대표 12-17 «gcloud auth login 이 필요 없는 구조로 · SA 로 하기로 했었다»).
// The scene drives the REAL seams — only the cloud CLIs (gcloud · aws · az) are fakes on PATH and the vault is a fake getSecret:
//   door     = src/fleet/gcp-keyless-auth.ts gcpAutomationAuth (WIF config + AWS subject from the vault → the gcloud child env)
//   census   = src/fleet/cloud-host-inventory.ts cloudHostInventory (the guardian's 3-project door · human callers = expired)
//   roster   = scripts/res/res-actuator.sh roster (zsh · AWS · GCP · Azure) → src/res-graphs/vm-roster.ts rosterCollect (incident door)
//   actor    = scripts/res/spot-actuator.sh terminate (bash · the spot graph's one cloud seam)
// The fake gcloud answers ONLY a keyless call: CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE names a readable external_account config,
// the WIF subject's AWS env is present and no --account/--impersonate flag rides along; anything else = «Reauthentication failed».
//   E1 / U1  human re-auth expired · WIF healthy → the census measures GCP across every door project ⊕ the roster lists all 3 clouds.
//   E2       WIF configured but the AWS subject is missing → census GCP `unavailable` reason `auth` ⊕ roster «#probe-failed gcp» ⊕ one
//            guardian incident for gcp (never a quiet «0 VMs») · E2b the helper itself broken → roster #probe-failed ⊕ actor exit 1.
//   E3       the actor deleting a spot VM that carries a keep-on label → exit 3 refused · no delete call reached the cloud.
// No shadow mode: the same code paths run live on HQ with the vault's GCP_WIF_CRED_CONFIG(_ACTOR).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cloudHostInventory } from '../../../fleet/cloud-host-inventory.js';
import { gcpAutomationAuth, gcpStopGuard, loadGcpAuthPolicy, type GcpAutomationRole } from '../../../fleet/gcp-keyless-auth.js';
import { keylessExports } from '../../../../scripts/lib/gcp-keyless-env.js';
import { loadVmRosterPolicy, rosterCollect } from '../../../res-graphs/vm-roster.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POL = loadGcpAuthPolicy();
const PROJECTS = ['sim-proj-a', 'sim-proj-b', 'sim-proj-c'];
const wifConfig = (sa: string) => JSON.stringify({
  type: 'external_account', audience: '//iam.googleapis.com/projects/0/locations/global/workloadIdentityPools/sim/providers/sim',
  subject_token_type: 'urn:ietf:params:aws:token-type:aws4_request', token_url: 'https://sts.googleapis.com/v1/token',
  service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${sa}:generateAccessToken`,
  credential_source: { environment_id: 'aws1', regional_cred_verification_url: 'https://sts.{region}.amazonaws.com?Action=GetCallerIdentity&Version=2011-06-15' },
});

const FAKE_GCLOUD = `#!/bin/bash
# keyless only: a readable external_account override · the AWS subject env · no human account / impersonation flag
for a in "$@"; do case $a in --account=*|--impersonate-service-account*) echo "ERROR: Reauthentication failed. cannot prompt during non-interactive execution." >&2; exit 1;; esac; done
f=\${CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE:-}
if [[ -z $f || ! -r $f ]] || ! grep -q external_account "$f" || [[ -z \${AWS_ACCESS_KEY_ID:-} ]]; then echo "ERROR: Reauthentication failed. cannot prompt during non-interactive execution." >&2; exit 1; fi
echo "$*" >> "$SIM_GCLOUD_LOG"
args="$*"
case $args in
  *"instances list"*--format=json*) p=$(sed -n 's/.*--project=\\([^ ]*\\).*/\\1/p' <<<"$args"); echo "[{\\"id\\":\\"1$RANDOM\\",\\"name\\":\\"vm-$p\\",\\"status\\":\\"RUNNING\\"}]";;
  *"instances list"*) printf 'sim-gcp-1\\tRUNNING\\te2-small\\n';;
  *"instances describe"*--format=json*) echo '{"labels":{"owner":"guardian-spot","elanous-host":"'"$SIM_HOST"'","'"$SIM_KEEPON_KEY"'":"true"}}';;
  *"instances describe"*) printf 'guardian-spot\\t%s\\n' "$SIM_HOST";;
  *"instances delete"*) echo deleted >> "$SIM_DELETE_LOG";;
  *) echo "[]";;
esac
`;
const FAKE_AWS = `#!/bin/bash
printf 'sim-aws-1\\trunning\\tt3.large\\ti-0sim\\tNone\\n'
`;
const FAKE_AZ = `#!/bin/bash
printf 'sim-az-1\\tVM running\\tStandard_D2s_v5\\n'
`;

export interface KeylessObserved {
  e1: { gcp: string; hosts: number; humanCalls: number };
  u1: { providers: string[]; probeFailed: string[] };
  e2: { gcp: string; reason?: string; mode: string; probeFailed: string[]; incidents: string[] };
  e3: { rc: number | null; deletes: number; guard: string; err: string };
}

export async function keylessScene(dir: string): Promise<{ ok: boolean; why: string[]; observed: KeylessObserved }> {
  const why: string[] = [];
  const bin = join(dir, 'bin'); mkdirSync(bin, { recursive: true });
  for (const [n, body] of [['gcloud', FAKE_GCLOUD], ['aws', FAKE_AWS], ['az', FAKE_AZ]] as const) { writeFileSync(join(bin, n), body); chmodSync(join(bin, n), 0o755); }
  const gLog = join(dir, 'gcloud.log'); const delLog = join(dir, 'delete.log');
  const vault = (withAws: boolean) => (id: string): string | undefined => {
    if (id === POL.wif.reader) return wifConfig('sim-reader@sim.iam.gserviceaccount.com');
    if (id === POL.wif.actor) return wifConfig('sim-actor@sim.iam.gserviceaccount.com');
    if (withAws && POL.awsEnv.includes(id)) return `sim-${id.toLowerCase()}`;
    return undefined;
  };
  // the human session is «expired»: an empty CLOUDSDK_CONFIG and no AWS env of its own
  const baseEnv: NodeJS.ProcessEnv = Object.assign(Object.create(null) as NodeJS.ProcessEnv, { PATH: `${bin}:${process.env.PATH ?? ''}`, ELANOUS_CLOUD_CLI_DIR: bin, HOME: process.env.HOME, CLOUDSDK_CONFIG: join(dir, 'empty-gcloud'),
    SIM_GCLOUD_LOG: gLog, SIM_DELETE_LOG: delLog, SIM_HOST: 'spot-sim1', SIM_KEEPON_KEY: POL.keepOnLabels[0]! });
  const authFor = (role: GcpAutomationRole, withAws: boolean) => gcpAutomationAuth(role, { getSecret: vault(withAws), baseEnv, credDir: join(dir, `cred-${withAws}`) });
  const run = (env: NodeJS.ProcessEnv) => async (command: string, args: string[], callEnv?: NodeJS.ProcessEnv) => {
    const r = spawnSync(command, args, { encoding: 'utf8', env: callEnv ?? env });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const door = { projects: PROJECTS, impersonate: 'guardian-sa@{project}.iam.gserviceaccount.com', callers: ['expired-human@sim'] };
  const fakeKeyless = (withAws: boolean) => {
    const p = join(dir, `keyless-${withAws}.sh`);
    // --stop-guard runs the REAL helper (the one guard) · --role prints the real exports computed from the fake vault
    writeFileSync(p, `#!/bin/bash\n[[ $1 == --stop-guard ]] && exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(REPO, 'scripts/lib/gcp-keyless-env.ts'))} --stop-guard\ncase "$2" in reader) cat ${JSON.stringify(join(dir, `exp-reader-${withAws}`))};; actor) cat ${JSON.stringify(join(dir, `exp-actor-${withAws}`))};; esac\n`);
    for (const role of ['reader', 'actor'] as const) writeFileSync(join(dir, `exp-${role}-${withAws}`), keylessExports(role, authFor(role, withAws)));
    chmodSync(p, 0o755); return p;
  };
  const roster = (withAws: boolean, incidents: string[], helper?: string) => rosterCollect({
    now: new Date(), live: true, root: join(dir, `res-${withAws}`), seatState: join(dir, 'seat-state'), leases: () => [],
    actuate: (step, host) => {
      if (step === 'map') return { status: 0, stdout: 'sim-gcp\tgcp\tsim-gcp-1\tz\te2-small\tlinux\t\n', stderr: '' };
      const r = spawnSync('zsh', [join(REPO, 'scripts/res/res-actuator.sh'), step, host], { encoding: 'utf8', env: { ...baseEnv, ELANOUS_GCP_KEYLESS_ENV: helper ?? fakeKeyless(withAws), ELANOUS_GCP_PROJECT: PROJECTS[0] } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    incident: { raise: (i) => { incidents.push(i.key); return 'raised'; }, resolve: () => 'resolved' },
    policy: loadVmRosterPolicy(), shadow: (w) => ({ ...w, outcome: 'shadow' }),
  });

  // E1 — human expired · WIF healthy → GCP measured across every project, no human call answered
  writeFileSync(gLog, '');
  const s1 = await cloudHostInventory(run(baseEnv), door, authFor('reader', true));
  const gcp1 = s1.providers.find(p => p.provider === 'gcp');
  const e1 = { gcp: gcp1?.status ?? 'missing', hosts: s1.hosts.filter(h => h.provider === 'gcp').length, humanCalls: readFileSync(gLog, 'utf8').split('\n').filter(l => /--account=|--impersonate/.test(l)).length };
  if (e1.gcp !== 'measured' || e1.hosts !== PROJECTS.length || e1.humanCalls !== 0) why.push(`E1 census ${JSON.stringify(e1)}`);
  // U1 — the roster: all three clouds answered keylessly
  const inc1: string[] = [];
  const r1 = roster(true, inc1) as { outcome: string; probeFailed?: string[] };
  const vms = JSON.parse(existsSync(join(dir, 'res-true/vm-roster/snapshot.json')) ? readFileSync(join(dir, 'res-true/vm-roster/snapshot.json'), 'utf8') : '{"vms":[]}') as { vms: Array<{ provider: string }> };
  const u1 = { providers: [...new Set(vms.vms.map(v => v.provider))].sort(), probeFailed: r1.probeFailed ?? [] };
  if (r1.outcome !== 'ok' || u1.providers.join(',') !== 'aws,azure,gcp' || u1.probeFailed.length) why.push(`U1 roster ${r1.outcome} ${JSON.stringify(u1)}`);

  // E2 — WIF configured, AWS subject missing → «측정 불가» red + incident (never «0 VMs»)
  const bad = authFor('reader', false);
  const s2 = await cloudHostInventory(run(baseEnv), door, bad);
  const gcp2 = s2.providers.find(p => p.provider === 'gcp');
  const inc2: string[] = [];
  const r2 = roster(false, inc2) as { outcome: string; probeFailed?: string[] };
  const e2 = { gcp: gcp2?.status ?? 'missing', ...(gcp2?.reason ? { reason: gcp2.reason } : {}), mode: bad.mode, probeFailed: r2.probeFailed ?? [], incidents: inc2 };
  // E2b — the helper itself broken (bun missing · crash): roster and actor refuse — never a silent human-session fallback
  const broken = join(dir, 'keyless-broken.sh'); writeFileSync(broken, '#!/bin/bash\nexit 1\n'); chmodSync(broken, 0o755);
  const inc3: string[] = [];
  const r3 = roster(true, inc3, broken) as { probeFailed?: string[] };
  const offerList = JSON.stringify({ provider: 'gcp', zone: 'sim-z', project: PROJECTS[0], impersonate: 'sim-actor@sim.iam.gserviceaccount.com' });
  const lb = spawnSync('bash', [join(REPO, 'scripts/res/spot-actuator.sh'), 'list', '-', offerList], { encoding: 'utf8', env: { ...baseEnv, ELANOUS_GCP_KEYLESS_ENV: broken } });
  if (!(r3.probeFailed ?? []).includes('gcp') || !inc3.includes('vm-roster-probe:gcp') || lb.status !== 1) why.push(`E2b broken helper roster=${JSON.stringify(r3.probeFailed)} actor rc=${lb.status}`);
  if (e2.mode !== 'unmeasurable' || e2.gcp !== 'unavailable' || e2.reason !== 'auth' || !e2.probeFailed.includes('gcp') || !inc2.includes('vm-roster-probe:gcp')) why.push(`E2 ${JSON.stringify(e2)}`);

  // E3 — the actor refuses a keep-on VM (spot seam · fake cloud answers the label) · and the module guard agrees
  writeFileSync(delLog, '');
  const offer = JSON.stringify({ provider: 'gcp', zone: 'sim-z', project: PROJECTS[0], impersonate: 'sim-actor@sim.iam.gserviceaccount.com' });
  const t = spawnSync('bash', [join(REPO, 'scripts/res/spot-actuator.sh'), 'terminate', 'spot-sim1', offer], { encoding: 'utf8', env: { ...baseEnv, ELANOUS_GCP_KEYLESS_ENV: fakeKeyless(true) } });
  const guard = gcpStopGuard({ [POL.keepOnLabels[0]!]: 'true' }, POL);
  const e3 = { rc: t.status, deletes: readFileSync(delLog, 'utf8').split('\n').filter(Boolean).length, guard: guard.allowed ? 'allowed' : guard.reason, err: (t.stderr ?? '').trim().slice(-200) };
  if (e3.rc !== 3 || e3.deletes !== 0 || guard.allowed || !/keep-on/.test(e3.err)) why.push(`E3 ${JSON.stringify(e3)}`);

  return { ok: why.length === 0, why, observed: { e1, u1, e2, e3 } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF',
  title: 'GCP automation reads and acts without a human token (WIF) · a credential failure is «측정 불가» with an incident · keep-on VMs are refused',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'gcp-keyless-'));
    try {
      const r = await keylessScene(dir);
      return r.ok ? { ok: true } : { ok: false, diff: r.why.join('\n'), reason: 'gcp keyless scene' };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
