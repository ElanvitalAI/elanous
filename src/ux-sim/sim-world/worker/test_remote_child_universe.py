"""Validate the recorded evidence from the real worker SimWorld scenes."""

import json
import os
import re
import subprocess
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[4]
EVENTS = {
    "RTU-SAME-SHA": "rtu-same-sha",
    "RTU-SHA-FETCH": "rtu-sha-fetch",
    "RTU-DIRTY-PATCH": "rtu-dirty-patch",
    "RTU-PROD-WRITE-REFUSED": "rtu-prod-write",
    "RTU-WORKER-OFFLINE": "rtu-worker-offline",
    "RTU-PROD-PARENT": "rtu-prod-parent",
    "RTU-CACHE-LRU": "rtu-cache-lru",
}
RUN_PACK = """
import { runSimWorldPackInProcess } from './src/ux-sim/sim-world/kernel.ts';

const [runDir, seed, ...ids] = process.argv.slice(1);
for (const only of ids) {
  const { rows, events } = await runSimWorldPackInProcess({
    world: 'worker', seed: Number(seed), engine: 'legacy', only, runDir,
    packRoot: 'src/ux-sim/worlds',
    expectFile: 'src/ux-sim/worlds/sim-world-expect.json',
    expectBaseFile: null,
  });
  if (rows.length !== 1 || rows[0].verdict !== 'pass' ||
      events.some(event => event.kind !== 'only-filtered')) {
    throw new Error(JSON.stringify({ rows, events }));
  }
}
"""


def read_jsonl(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.mark.parametrize("seed", [1, 2])
def test_remote_child_universe(seed, tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    result = subprocess.run(
        ["bun", "-e", RUN_PACK, "--", str(tmp_path), str(seed), *EVENTS],
        cwd=ROOT,
        env={"PATH": os.environ["PATH"], "HOME": str(home), "LANG": "C"},
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert not (home / ".elanous" / "run-ledger").exists()
    for scenario, kind in EVENTS.items():
        record = tmp_path / scenario
        assert json.loads((record / "verdict.json").read_text()) == {
            "world": "worker", "scenario": scenario, "engine": "legacy", "seed": seed,
            "expected": "green", "actual": "pass", "verdict": "pass",
            "diffFirstLine": None, "observedReason": None,
        }
        walk = json.loads((record / "walk.json").read_text())
        assert walk == {
            "schema": "sim-world.walk/1", "world": "worker", "scenario": scenario,
            "engine": "legacy", "seed": seed, "steps": [], "terminal": None,
        }
        assert read_jsonl(record / "seam-calls.jsonl") == []
        assert read_jsonl(record / "claims.jsonl") == []
        [event] = read_jsonl(record / "events.jsonl")
        assert event["kind"] == kind and event["seq"] == 0
        assert_evidence(kind, event["data"])


def assert_evidence(kind, data):
    if kind == "rtu-prod-write":
        assert data == {
            "signal": "ELANOUS_REMOTE_UNIVERSE=test", "ledgerRefused": True,
            "boot": False, "realExit": 86, "bootRefused": True,
            "ledgerBefore": {"sentinel.jsonl": "production fixture\n"},
            "ledgerAfter": {"sentinel.jsonl": "production fixture\n"},
        }
        return

    expected_transport = {
        "rtu-same-sha": ["launcher"],
        "rtu-sha-fetch": ["launcher", "launcher"],
        "rtu-dirty-patch": ["launcher", "launcher"],
        "rtu-worker-offline": ["offline", "launcher"],
        "rtu-prod-parent": ["launcher"],
        "rtu-cache-lru": ["launcher", "launcher", "launcher"],
    }
    assert data["transport"] == expected_transport[kind]
    if kind == "rtu-cache-lru":
        keys = data["keys"]
        assert len(set(keys)) == 3
        assert all(re.fullmatch(r"[0-9a-f]{40}", key) for key in keys)
        assert data["left"] == sorted(keys[1:])
        assert data["outputs"] == [probe(key, f"v{index}") for index, key in enumerate(keys, 1)]
        fetched, mirror, run, evicted = data["lines"]
        assert_mirror(mirror, keys[-1])
        assert fetched == f"fetch {keys[-1]}"
        assert_run(run, keys[-1])
        assert evicted == f"evicted {keys[0]}"
        return

    head = data["head"]
    assert re.fullmatch(r"[0-9a-f]{40}", head)
    if kind == "rtu-prod-parent":
        assert data["output"] == f"prod|{head}|v1|-|{head}"
        present, mirror, run = data["lines"]
        assert present == f"commit-present {head}"
        assert_mirror(mirror, head, "prod")
        assert_run(run, head, kind="prod")
        assert data["stateRoots"] == []
        return

    if kind == "rtu-same-sha":
        assert data["output"] == probe(head, "v1")
        present, mirror, run = data["lines"]
        assert_mirror(mirror, head)
        assert present == f"commit-present {head}"
        assert_run(run, head)
        assert data["stateRoots"] == []
    elif kind == "rtu-sha-fetch":
        assert data["fetched"] == [f"fetch {head}"]
        assert data["again"] == [f"cache-hit {head}"]
        assert data["outputs"] == [probe(head, "v2")] * 2
    elif kind == "rtu-dirty-patch":
        base, patch_hash = data["base"], data["patchHash"]
        assert re.fullmatch(r"[0-9a-f]{40}", base) and base != head
        assert re.fullmatch(r"[0-9a-f]{64}", patch_hash)
        assert data["output"] == probe(base, "v3-dirty", "fresh", head)
        assert data["cacheKeys"] == [f"{base}-{patch_hash[:16]}"]
        present, applied, mirror, run = data["lines"]
        assert_mirror(mirror, head)
        assert present == f"commit-present {base}"
        assert applied == f"patch-applied {patch_hash}"
        assert_run(run, head, base, patch_hash)
        assert data["badExit"] == 84 and data["hashMismatch"] is True
    else:
        assert kind == "rtu-worker-offline"
        assert data["moves"] == ["worker-a→worker-b"]
        assert data["out"] == {
            "kind": "result", "ranOn": "worker-b", "redispatches": 1,
            "result": {"ok": True, "output": probe(head, "v1")},
        }


def probe(base, content, untracked="-", head=None):
    return f"test|{base}|{content}|{untracked}|{head or base}"


def assert_mirror(line, head, kind="test"):
    prefix = f"credential-mirror kind={kind} head={head}"
    assert re.fullmatch(re.escape(prefix) + r" config=[0-9a-f]{12} status=missing", line)


def assert_run(line, head, base=None, patch="none", kind="test"):
    prefix = f"run kind={kind} head={head} base={base or head} patch={patch}"
    # The recorder keeps the real launcher line. The config and state tag vary per run.
    assert re.fullmatch(
        re.escape(prefix) + rf" config=([0-9a-f]{{12}}) state=/.+/rtu-{kind}-\1-[^/]+", line,
    )
