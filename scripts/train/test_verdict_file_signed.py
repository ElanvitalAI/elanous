"""VERDICT-FILE-SIGNED (0.4.7 P1): end-to-end verification of Ed25519 judiciary verdict signing and polling."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
HEAD12 = HEAD[:12]


def _resolve_bun_bin() -> tuple[str, dict[str, str]]:
    env = os.environ.copy()
    extra_dirs = [str(Path.home() / ".bun" / "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
    cur_path = env.get("PATH", "")
    env["PATH"] = ":".join([*extra_dirs, cur_path]) if cur_path else ":".join(extra_dirs)
    bun_bin = shutil.which("bun", path=env["PATH"]) or "bun"
    return bun_bin, env


def run_bun_eval(script: str, env_dir: Path) -> dict:
    bun_bin, env = _resolve_bun_bin()
    env["VERDICT_TEST_ROOT"] = str(env_dir)
    proc = subprocess.run(
        [bun_bin, "-e", script],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=30,
        env=env,
    )
    if proc.returncode != 0:
        raise AssertionError(f"bun -e failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
    return json.loads(proc.stdout.strip().splitlines()[-1])


class VerdictFileSignedTest(unittest.TestCase):
    def test_verdict_file_signed_valid_seats_and_mob1_quarantine(self):
        with tempfile.TemporaryDirectory(prefix="verdict-file-signed-") as tmp:
            root = Path(tmp)
            script = f"""
import {{ generateKeyPairSync, sign as cryptoSign }} from 'node:crypto';
import {{ mkdirSync, readFileSync, writeFileSync }} from 'node:fs';
import {{ join }} from 'node:path';
import {{
  provisionJudVerdictKey,
  signJudVerdict,
  verdictPayloadSha256,
  verdictSigningBytes,
  pollJudVerdictFiles,
}} from './src/kit/verdict-sign/index.ts';

const root = process.env.VERDICT_TEST_ROOT!;
const reviewDir = join(root, 'review-results');
mkdirSync(reviewDir, {{ recursive: true }});
const head = '{HEAD}';
const head12 = '{HEAD12}';

provisionJudVerdictKey('JUD', {{ stateRoot: root }});
provisionJudVerdictKey('JUD-B', {{ stateRoot: root }});
const prov3 = provisionJudVerdictKey('JUD-3', {{ stateRoot: root }});

for (const [prefix, seat, pr] of [
  ['jud', 'JUD', 41601],
  ['judb', 'JUD-B', 41602],
  ['jud3', 'JUD-3', 41603],
] as const) {{
  const signed = signJudVerdict(
    {{ pr, headCommit: head, reviewed: true, verdict: 'pass', reviewer: seat, mustFix: [] }},
    {{ seat, callerSeat: seat, stateRoot: root }},
  );
  writeFileSync(join(reviewDir, `${{prefix}}-${{pr}}-${{head12}}.json`), JSON.stringify(signed));
}}

// MOB-1 impersonation: rogue Ed25519 key claiming reviewer=JUD-B
const mob1 = generateKeyPairSync('ed25519');
const mob1Body = {{ pr: 41610, headCommit: head, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] }};
const mob1Sha = verdictPayloadSha256(mob1Body);
const mob1At = '2026-12-01T12:00:00.000Z';
const mob1Sig = cryptoSign(
  null,
  verdictSigningBytes({{
    v: 1, pr: 41610, headCommit: head, verdict: 'pass', reviewer: 'JUD-B', signer: 'JUD-B',
    keyId: 'mob-1-key', at: mob1At, payloadSha256: mob1Sha,
  }}),
  mob1.privateKey,
).toString('base64');
writeFileSync(join(reviewDir, `judb-41610-${{head12}}.json`), JSON.stringify({{
  ...mob1Body,
  verdictSignature: {{ v: 1, alg: 'ed25519', signer: 'JUD-B', keyId: 'mob-1-key', at: mob1At, payloadSha256: mob1Sha, signature: mob1Sig }},
}}));

// Tampered body
const tampered = signJudVerdict(
  {{ pr: 41611, headCommit: head, reviewed: true, verdict: 'hold', reviewer: 'JUD-B', mustFix: ['blocker'] }},
  {{ seat: 'JUD-B', callerSeat: 'JUD-B', stateRoot: root }},
);
writeFileSync(join(reviewDir, `judb-41611-${{head12}}.json`), JSON.stringify({{ ...tampered, verdict: 'pass', mustFix: [] }}));

// Missing signature
writeFileSync(join(reviewDir, `jud-41612-${{head12}}.json`), JSON.stringify({{
  pr: 41612, headCommit: head, reviewed: true, verdict: 'pass', reviewer: 'JUD', mustFix: [],
}}));

// Bad signature
const badSig = signJudVerdict(
  {{ pr: 41613, headCommit: head, reviewed: true, verdict: 'pass', reviewer: 'JUD', mustFix: [] }},
  {{ seat: 'JUD', callerSeat: 'JUD', stateRoot: root }},
);
const flipped = (badSig.verdictSignature.signature[0] === 'A' ? 'B' : 'A') + badSig.verdictSignature.signature.slice(1);
writeFileSync(join(reviewDir, `jud-41613-${{head12}}.json`), JSON.stringify({{
  ...badSig, verdictSignature: {{ ...badSig.verdictSignature, signature: flipped }},
}}));

// Key seat != reviewer seat (JUD-3 key signing reviewer=JUD-B)
const jud3Priv = readFileSync(join(root, 'jud-verdict-keys', 'JUD-3.key'), 'utf8');
const crossBody = {{ pr: 41614, headCommit: head, reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] }};
const crossSha = verdictPayloadSha256(crossBody);
const crossAt = '2026-12-01T12:00:05.000Z';
const crossSig = cryptoSign(
  null,
  verdictSigningBytes({{
    v: 1, pr: 41614, headCommit: head, verdict: 'pass', reviewer: 'JUD-B', signer: 'JUD-B',
    keyId: prov3.keyId, at: crossAt, payloadSha256: crossSha,
  }}),
  jud3Priv,
).toString('base64');
writeFileSync(join(reviewDir, `judb-41614-${{head12}}.json`), JSON.stringify({{
  ...crossBody,
  verdictSignature: {{ v: 1, alg: 'ed25519', signer: 'JUD-B', keyId: prov3.keyId, at: crossAt, payloadSha256: crossSha, signature: crossSig }},
}}));

const pollerLogPath = join(root, 'poller.jsonl');
const res = pollJudVerdictFiles({{ reviewResultsDir: reviewDir, stateRoot: root, pollerLogPath }});
const quarantine = readFileSync(join(root, 'op-quarantine', 'verdict-quarantine.jsonl'), 'utf8')
  .trim().split('\\n').map((l) => JSON.parse(l));
console.log(JSON.stringify({{ landed: res.landed, quarantined: res.quarantined, quarantine }}));
"""
            out = run_bun_eval(script, root)
            landed_pairs = sorted((r["pr"], r["seat"]) for r in out["landed"])
            self.assertEqual(landed_pairs, [(41601, "JUD"), (41602, "JUD-B"), (41603, "JUD-3")])
            self.assertTrue(all(r["landed"] is True for r in out["landed"]))

            q_by_pr = {r["pr"]: r for r in out["quarantined"]}
            self.assertEqual(set(q_by_pr.keys()), {41610, 41611, 41612, 41613, 41614})
            self.assertTrue(all(r["landed"] is False and r["quarantinedTo"] == "OP" for r in q_by_pr.values()))
            self.assertEqual(q_by_pr[41610]["reason"], "verdict-key-not-trusted")
            self.assertEqual(q_by_pr[41611]["reason"], "verdict-payload-tampered")
            self.assertEqual(q_by_pr[41612]["reason"], "verdict-signature-missing")
            self.assertEqual(q_by_pr[41613]["reason"], "verdict-signature-invalid")
            self.assertEqual(q_by_pr[41614]["reason"], "verdict-key-not-trusted")
            self.assertEqual(len(out["quarantine"]), 5)

    def test_verdict_file_signed_failure_paths_read_and_write(self):
        with tempfile.TemporaryDirectory(prefix="verdict-file-signed-fail-") as tmp:
            root = Path(tmp)
            script = f"""
import {{ mkdirSync, readFileSync, writeFileSync }} from 'node:fs';
import {{ join }} from 'node:path';
import {{ provisionJudVerdictKey, signJudVerdict, pollJudVerdictFiles }} from './src/kit/verdict-sign/index.ts';

const root = process.env.VERDICT_TEST_ROOT!;
const reviewDir = join(root, 'review-results');
mkdirSync(reviewDir, {{ recursive: true }});
provisionJudVerdictKey('JUD-B', {{ stateRoot: root }});

const filePath = join(reviewDir, 'judb-41620-{HEAD12}.json');
writeFileSync(filePath, JSON.stringify(signJudVerdict(
  {{ pr: 41620, headCommit: '{HEAD}', reviewed: true, verdict: 'pass', reviewer: 'JUD-B', mustFix: [] }},
  {{ seat: 'JUD-B', callerSeat: 'JUD-B', stateRoot: root }},
)));

const readFail = pollJudVerdictFiles({{
  reviewResultsDir: reviewDir,
  stateRoot: root,
  readFile: () => {{ throw new Error('EACCES injected'); }},
}});
const writeFail = pollJudVerdictFiles({{
  reviewResultsDir: reviewDir,
  stateRoot: root,
  writeLand: () => {{ throw new Error('ENOSPC injected'); }},
}});
console.log(JSON.stringify({{ readFail, writeFail }}));
"""
            out = run_bun_eval(script, root)
            rf = out["readFail"]
            self.assertEqual(len(rf["landed"]), 0)
            self.assertEqual(len(rf["failed"]), 1)
            self.assertEqual(rf["failed"][0]["status"], "read-failed")
            self.assertIs(rf["failed"][0]["landed"], False)
            self.assertEqual(rf["failed"][0]["reason"], "verdict-file-read-failed")

            wf = out["writeFail"]
            self.assertEqual(len(wf["landed"]), 0)
            self.assertEqual(len(wf["failed"]), 1)
            self.assertEqual(wf["failed"][0]["status"], "land-write-failed")
            self.assertIs(wf["failed"][0]["landed"], False)
            self.assertEqual(wf["failed"][0]["reason"], "verdict-land-write-failed")


if __name__ == "__main__":
    unittest.main()
