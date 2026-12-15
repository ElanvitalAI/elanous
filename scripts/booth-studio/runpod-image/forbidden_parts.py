"""Inventory the worker's installed parts and fail the build on policy matches."""
import argparse
import json
from pathlib import Path
import re
import site
import subprocess
import sys

import yaml


def load_policy(path):
    document = yaml.safe_load(path.read_text())
    entries = document.get("forbidden") if isinstance(document, dict) else None
    if (not isinstance(entries, list) or not entries
            or any(not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9]*", name)
                   for name in entries)
            or len(set(entries)) != len(entries)):
        raise ValueError("Invalid worker parts policy")
    return entries


def inventory():
    freeze = subprocess.check_output(
        [sys.executable, "-m", "pip", "freeze", "--all"], text=True
    ).splitlines()
    # Direct references need only the distribution name for policy matching.
    freeze = [line.partition(" @ ")[0] for line in freeze if line and not line.startswith("#")]
    paths = set()
    roots = {Path(p) for p in site.getsitepackages() + site.getsitepackages([sys.base_prefix])}
    roots.update((Path("/src"), Path("/app"), Path("/licenses")))
    for root in roots:
        if root.exists():
            paths.update(str(path) for path in root.rglob("*"))
    return {"pipFreeze": sorted(freeze), "paths": sorted(paths)}


def judge(receipt, forbidden):
    names = [re.split(r"[\s<>=!~\[]", line.strip(), maxsplit=1)[0] for line in receipt["pipFreeze"]]
    names.extend(part for path in receipt["paths"] for part in path.split("/"))
    names = [name.lower() for name in names]
    hits = []
    for name in forbidden:
        tail = "" if name == "hunyuan3d" else r"($|[^a-z0-9])"
        pattern = re.compile(r"(^|[^a-z0-9])" + name + tail)
        if any(pattern.search(part) for part in names):
            hits.append(name)
    return hits


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("policy", type=Path)
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    forbidden = load_policy(args.policy)
    receipt = inventory()
    args.receipt.write_text(json.dumps(receipt, indent=2) + "\n")
    hits = judge(receipt, forbidden)
    print(f"forbidden parts: {len(hits)}")
    for hit in hits:
        print(hit)
    sys.exit(bool(hits))
