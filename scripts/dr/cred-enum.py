#!/usr/bin/env python3
# cred-enum.py — cred-spec.tsv → 묶을 파일 목록 ⊕ 매니페스트(경로·크기·mtime·sha8). 값은 해시만 · 출력 0.
# cell: DR-CREDENTIAL-VAULT · expires: 제품 CLI `eln secret dr snapshot` 착지 때 은퇴
import glob, hashlib, os, re, sys

spec, cls, list_out, man_out = sys.argv[1:5]
home = os.path.expanduser("~")
EXCL = re.compile(r"(/node_modules/|/\.venv/|/__pycache__/|/\.git/|\.lock$|/logs?/|\.log$|_mbp(\.pub)?$|_to_mbp|github_mbp|\.corrupt)")
rows = {}
for line in open(spec, encoding="utf-8"):
    if not line.strip() or line.startswith("#"):
        continue
    f = line.rstrip("\n").split("\t")
    if len(f) < 5:
        continue
    eid, _acct, ecls, restore, paths = f[:5]
    if ecls != cls or (restore == "relogin" and cls == "cred"):
        continue
    for p in paths.split("|"):
        for m in glob.glob(os.path.join(home, p)):
            cands = []
            if os.path.isdir(m) and not os.path.islink(m):
                for root, dirs, files in os.walk(m):
                    dirs[:] = [d for d in dirs if d not in ("node_modules", ".venv", "__pycache__", ".git", "logs", "log")]
                    cands += [os.path.join(root, x) for x in files]
            else:
                cands = [m]
            for c in cands:
                rel = os.path.relpath(c, home)
                if EXCL.search("/" + rel) or rel in rows:
                    continue
                try:
                    st = os.lstat(c)
                except OSError:
                    continue
                if os.path.islink(c):
                    s8 = hashlib.sha256(os.readlink(c).encode()).hexdigest()[:8]
                else:
                    h = hashlib.sha256()
                    with open(c, "rb") as fh:
                        for b in iter(lambda: fh.read(1 << 20), b""):
                            h.update(b)
                    s8 = h.hexdigest()[:8]
                rows[rel] = (eid, st.st_size, int(st.st_mtime), s8)
with open(list_out, "w") as L, open(man_out, "w") as M:
    for rel in sorted(rows):
        eid, sz, mt, s8 = rows[rel]
        L.write(rel + "\n")
        M.write(f"{eid}\t{rel}\t{sz}\t{mt}\t{s8}\n")
