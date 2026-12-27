// AWS-SPOT-DISK-ONE-SIZE — 12-24 an amd64 spot came up with its image's 60 GB while the arm64 ones had 150: with two checks on it there was
// less room than a fleet body asks for, so it took none. Real policy · real offerArg · the real launch script; only the aws command is played.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotPolicy, offerArg, type SpotOffer } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const execFileAsync = promisify(execFile);
const REPO = join(import.meta.dir, '../../../..');
interface Disk { DeviceName: string; Ebs: { VolumeSize: number; DeleteOnTermination: boolean } }

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const home = mkdtempSync(join(tmpdir(), 'aws-disk-'));
  try {
    const bin = join(home, '.local', 'bin'), key = join(home, '.ssh', 'k');
    mkdirSync(bin, { recursive: true }); mkdirSync(join(home, '.ssh'));
    writeFileSync(key, 'x'); writeFileSync(`${key}.pub`, 'ssh-ed25519 AAAA hq');
    writeFileSync(join(bin, 'eln'), "#!/bin/bash\necho \"export TS_JOIN='abc'\"\n", { mode: 0o755 });
    writeFileSync(join(bin, 'aws'), `#!/bin/bash
case "$1 $2" in
  "s3 cp") cat >/dev/null ;;
  "s3 presign") echo 'https://example.invalid/k' ;;
  "ec2 describe-images") printf 'ami-1\\t%s\\n' "$IMAGE_GB" ;;
  "ec2 run-instances") printf '%s\\n' "$@" > "$AWS_LOG"; echo 'i-1' ;;
  "ec2 describe-instances") echo '1.2.3.4' ;;
esac
exit 0
`, { mode: 0o755 });
    const pol = loadSpotPolicy();
    const size = pol.providers.aws.diskGb;
    const launch = async (o: SpotOffer, host: string, imageGb = 60): Promise<Disk[] | string> => {
      const log = join(home, `${host}.log`);
      const { source: _source, ...arg } = offerArg(o, pol); // the source upload has its own scene
      try {
        await execFileAsync('bash', ['scripts/res/spot-actuator.sh', 'launch', host, JSON.stringify({ ...arg, ...(o.market === 'on-demand' ? { fixed: true } : {}), sshKey: key, joinKeySecret: 'TS_JOIN' })],
          { cwd: REPO, encoding: 'utf8', env: { ...process.env, HOME: home, AWS_LOG: log, IMAGE_GB: String(imageGb), PATH: `${bin}:${process.env.PATH}` } });
        const a = readFileSync(log, 'utf8').split('\n');
        const at = a.indexOf('--block-device-mappings');
        return at < 0 ? [] : JSON.parse(a[at + 1]!) as Disk[];
      } catch (error) {
        const e = error as { code?: number | string; stderr?: string; message?: string };
        return `launch ${e.code ?? 'unknown'}: ${(e.stderr || e.message || '').slice(-300)}`;
      }
    };
    const aws = [...pol.offers, pol.drillOffer, ...pol.replaceOffers].filter(o => o.provider === 'aws');
    const amd = aws.find(o => /^[a-z]\d+[ia]/u.test(o.type) && o.market === 'spot'), arm = aws.find(o => /^[a-z]\d+g/u.test(o.type) && o.market === 'spot');
    if (!amd || !arm) return { ok: false, reason: 'the policy has no amd64 and arm64 AWS spot offer', diff: aws.map(o => o.type).join(',') };
    const [amdDisks, armDisks, ownDisks, biggerDisks] = await Promise.all([
      launch(amd, 'spot-aws-sim-amd'), launch(arm, 'spot-aws-sim-arm'),
      launch({ ...amd, diskGb: size + 50 }, 'spot-aws-sim-own'), // an offer's own size
      launch(amd, 'spot-aws-sim-big', size + 10), // image larger than the policy
    ]);
    const seen = {
      amd: amdDisks, arm: armDisks, own: ownDisks, bigger: biggerDisks,
      other: aws.filter(o => offerArg(o, pol).rootGb !== (o.diskGb ?? size)).map(o => o.id),  // edge: no AWS offer is left on its image's size
      gcp: pol.offers.filter(o => o.provider === 'gcp' && 'rootGb' in offerArg(o, pol)).length,
    };
    ctx.recorder.event('aws-spot-disk-one-size', { size, ...seen });
    const one = (d: Disk[] | string, gb: number): boolean => Array.isArray(d) && d.length === 1 && d[0]!.Ebs.VolumeSize === gb && d[0]!.Ebs.DeleteOnTermination === true;
    const wrong = !one(seen.amd, size) ? 'an amd64 spot does not get the policy size, or its disk stays behind'
      : !one(seen.arm, size) ? 'an arm64 spot does not get the policy size, or its disk stays behind'
      : !one(seen.own, size + 50) ? "an offer's own size was lost"
      : !one(seen.bigger, size + 10) ? 'an image bigger than the policy size would be refused by AWS'
      : seen.other.length ? 'an AWS offer is left on its image size'
      : seen.gcp ? 'a GCP offer changed' : null;
    if (wrong) return { ok: false, reason: wrong, diff: JSON.stringify(seen) };
    for (const [label, disks] of [['amd', seen.amd], ['arm', seen.arm], ['own', seen.own], ['bigger', seen.bigger]] as const) {
      const root = Array.isArray(disks) ? disks[0] : undefined;
      if (!root || root.DeviceName !== '/dev/sda1' || root.Ebs.DeleteOnTermination !== true) {
        const msg = `${label}: expected root device /dev/sda1 with DeleteOnTermination=true, observed ${JSON.stringify(root ?? disks)}`;
        return { ok: false, reason: msg, diff: msg };
      }
    }
    return wrong ? { ok: false, reason: wrong, diff: JSON.stringify(seen) } : { ok: true };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'AWS-SPOT-DISK-ONE-SIZE', title: 'Every AWS machine gets the root disk the policy says, whatever its kind, and the disk goes with the machine', run },
];
