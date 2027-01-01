import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  remoteScript,
  withoutGitRepositoryOverrides,
} from "../../../self-implement/gate-remote.js";
import { loadTestFolderPolicy, runTestFolders } from "../../../kit/reap/test-folders.js";
import type { SimWorldScenario } from "../types.js";

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: "CHECK-FOLDER-GOES-WHEN-DONE",
    title:
      "Remote landing checks clean themselves and safely reclaim abandoned folders",
    async run({ universeRoot, recorder }) {
      const home = universeRoot;
      const scratchRoot = join(home, "scratch");
      const bin = join(home, ".bun", "bin");
      mkdirSync(bin, { recursive: true });
      const shim = (name: string, body: string) =>
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      shim("bun", 'test "$1" = install');
      shim(
        "df",
        'printf "Filesystem blocks used available capacity mounted\\nfixture 20000000 0 20000000 0%% /\\n"',
      );
      shim(
        "realpath",
        `test "$1" = -e && shift\nexec perl -MCwd=realpath -e 'exit 1 unless -e $ARGV[0]; print realpath($ARGV[0]), "\\n"' "$1"`,
      );
      mkdirSync(scratchRoot, { recursive: true });
      const env = withoutGitRepositoryOverrides({
        HOME: home,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        NODE_ENV: "test",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
      });
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, {
          cwd: home,
          env,
          encoding: "utf8",
          timeout: 5_000,
        });
        if (result.status !== 0)
          throw new Error(`fixture git failed: ${result.stderr}`);
        return result.stdout.trim();
      };
      const mirror = join(home, "mirror");
      git("init", "-q", mirror);
      git(
        "-C",
        mirror,
        "-c",
        "user.name=SimKit",
        "-c",
        "user.email=simkit@example.invalid",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "fixture",
      );
      const commit = git("-C", mirror, "rev-parse", "HEAD");
      git("-C", mirror, "update-ref", `refs/elanous/gate/${commit}`, commit);

      // C1: both a green and a red remote result remove their own folder and leave a durable receipt.
      const c1: Array<{
        requested: number;
        observed: number | null;
        removed: boolean;
        receipt: boolean;
        receiptExit: number | null;
      }> = [];
      for (const requested of [0, 3]) {
        const script = remoteScript({
          mirror,
          commit,
          fetchShas: [commit],
          installPwa: false,
          hostCap: 1,
          slotDir: join(home, "slots"),
          runLimitSeconds: 5,
          argv: [
            "sh",
            "-c",
            'printf "%s\\n" "$W" && exit "$1"',
            "fixture",
            String(requested),
          ],
        })
          .replace("TMPDIR=/var/tmp", 'TMPDIR="$HOME/scratch"')
          .replaceAll("/var/tmp", "$TMPDIR");
        const result = spawnSync("sh", ["-s"], {
          cwd: home,
          env,
          encoding: "utf8",
          timeout: 15_000,
          input: script,
        });
        const folder = result.stdout.trim();
        const receipt = join(
          home,
          ".cache/elanous/gate-remote-receipts",
          `${folder.split("/").at(-1)}.json`,
        );
        const parsed = existsSync(receipt)
          ? (JSON.parse(readFileSync(receipt, "utf8")) as { exit?: number })
          : {};
        const observation = {
          requested,
          observed: result.stderr.match(/^__GATE_REMOTE_RC=(\d+)$/m)?.[1]
            ? Number(result.stderr.match(/^__GATE_REMOTE_RC=(\d+)$/m)![1])
            : null,
          removed: !!folder && !existsSync(folder),
          receipt: parsed.exit === requested,
          receiptExit: parsed.exit ?? null,
        };
        recorder.event("done-when.c1", observation);
        c1.push(observation);
      }
      const c1Pass = c1.every(
        (row) => row.observed === row.requested && row.removed && row.receipt,
      );

      // C2: checks that were cut off left their folder. The regular cleaner reads the commits that were written beside the checkout.
      const NOW = Date.parse("2026-12-25T12:00:00Z"), policy = { ...loadTestFolderPolicy(), roots: [scratchRoot], work_roots: [], sim_roots: [] };
      const quiet = new Date(NOW - (policy.idle_hours + 1) * 3_600_000); // not-policy: an hour in ms
      const id = ["-c", "user.name=SimKit", "-c", "user.email=simkit@example.invalid"];
      writeFileSync(join(mirror, "public.pem"), "a file of the commit");
      git("-C", mirror, "add", "public.pem");
      git("-C", mirror, ...id, "commit", "-q", "-m", "a key-like file");
      const given = git("-C", mirror, "rev-parse", "HEAD");
      const lay = (name: string, commits: string | null, work: (tree: string) => void = () => {}) => {
        const dir = join(scratchRoot, `elanous-gate-remote-${name}`), tree = join(dir, "t");
        git("clone", "-q", "--shared", mirror, tree);
        if (commits !== null) writeFileSync(join(dir, "commits"), `${commits}\n`);
        work(tree);
        spawnSync("find", [dir, "-exec", "touch", "-h", "-t", "202612250100", "{}", "+"], { env: { ...env, TZ: "UTC" } });
        return dir;
      };
      const cut = lay("finished", given);
      const kept = {
        changed: lay("changed", given, tree => writeFileSync(join(tree, "public.pem"), "edited")),
        added: lay("added", given, tree => writeFileSync(join(tree, "notes.txt"), "mine")),
        own: lay("own", given, tree => void git("-C", tree, ...id, "commit", "-q", "--allow-empty", "-m", "mine")),
        unknown: lay("unknown", null),
        running: lay("running", given),
        lately: lay("lately", given),
        underSixHours: lay("under-six-hours", given),
      };
      utimesSync(join(kept.lately, "t"), new Date(NOW), new Date(NOW));
      const fiveHoursAgo = new Date(NOW - 5 * 3_600_000);
      utimesSync(kept.underSixHours, fiveHoursAgo, fiveHoursAgo);
      const pass2 = runTestFolders({ apply: true, policy, stateRoot: join(home, "state") }, { now: () => NOW, uid: process.getuid!(), inUse: () => `sh ${kept.running}/run.sh`, freeBytes: () => 0, durable: sha => sha === given });
      const stays = Object.entries(kept).filter(([, dir]) => existsSync(join(dir, "t"))).map(([name]) => name);
      const c2 = { quietSince: quiet.toISOString(), gone: !existsSync(cut), stays, removed: pass2.removed, kept: pass2.kept, refused: pass2.refused };
      const c2Pass = c2.gone && stays.length === Object.keys(kept).length && pass2.removed === 1;
      recorder.event("done-when.c2", c2);
      const pass = c1Pass && c2Pass;
      return pass
        ? { ok: true }
        : {
            ok: false,
            diff: `c1=${JSON.stringify(c1)} c2=${JSON.stringify(c2)}`,
          };
    },
  },
];
