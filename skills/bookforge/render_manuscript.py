#!/usr/bin/env python3
"""Render a manuscript or an existing book with the bundled Bookforge engine."""
import argparse
from datetime import date
import errno
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from render_app_docs import ENGINE, check_dependencies, python_310, run_script

STYLES = ("business", "practical", "insight")
METADATA = ("title", "subtitle", "author", "series", "date")


def split_manuscript(markdown, style):
    from markdown_it import MarkdownIt

    parser = MarkdownIt("commonmark")
    lines = markdown.split("\n")
    headings = []
    for token in parser.parse(markdown):
        if token.type == "heading_open" and token.level == 0 and token.markup == "#" and token.map:
            start, end = token.map
            match = re.match(r"^# +(.*?)(?: +#+)?[ \t]*$", lines[start])
            if match and match[1].strip():
                headings.append((start, end, match[1].strip()))
    if not headings:
        raise ValueError("Manuscript needs at least one top-level Markdown heading")

    preface = "\n".join(lines[:headings[0][0]]).strip("\n")
    chapters = []
    for index, (_, end, title) in enumerate(headings):
        stop = headings[index + 1][0] if index + 1 < len(headings) else len(lines)
        body = "\n".join(lines[end:stop]).strip("\n")
        if index == 0 and preface:
            body = "\n\n".join(part for part in (preface, body) if part)
        tokens = parser.parse(body)
        paragraph = next((tokens[i + 1].content for i, token in enumerate(tokens)
                          if token.type == "paragraph_open" and token.level == 0), "")
        summary = " ".join(paragraph.split())
        first_sentence = re.split(r"(?<=[.!?。！？])\s+", summary, maxsplit=1)[0]
        if style == "business":
            # Business bookmarks level-two headings as well as chapter openers.
            # Keep code blocks intact and keep the bookmark list aligned with the contents.
            body_lines = body.split("\n")
            for token in tokens:
                if token.type == "heading_open" and token.tag == "h2" and token.level == 0 and token.map:
                    start, stop = token.map
                    if token.markup == "##":
                        body_lines[start] = "#" + body_lines[start].lstrip()
                    else:
                        body_lines[start:stop] = ["### " + " ".join(body_lines[start:stop - 1])] + [""] * (stop - start - 1)
            body = "\n".join(body_lines)
        chapters.append(({"file": f"ch-{index + 1:02d}.md", "title": title,
                          "summary": summary[:120], "toc_line": first_sentence[:40]},
                         f"# {title}\n\n{body}\n"))
    return chapters


def write_json(path, data):
    temp = path.with_suffix(".json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def prepare_book(project, source, request, engine):
    outline = project / "outline.json"
    style = request["style"]
    chapters = split_manuscript(source.read_text(encoding="utf-8-sig"), style) if source else None
    if chapters and not outline.is_file():
        code, detail = run_script(
            "scaffold.py", project, "--style", style, "--length", "short", "--images", "none",
            "--title", request.get("title") or chapters[0][0]["title"],
            "--subtitle", request.get("subtitle", ""), "--author", request.get("author") or "ElanvitalAI",
            "--date", request.get("date") or date.today().isoformat()[:7],
            engine=engine, timeout=30)
        if code:
            raise ValueError("Bookforge scaffold failed: " + detail)

    metadata_path = project / "book.json"
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    metadata.update({key: request[key] for key in ("title", "subtitle", "author", "date") if request.get(key)})
    if chapters:
        metadata["title"] = request.get("title") or chapters[0][0]["title"]
    metadata["series"] = request.get("series") or metadata["title"]
    if not metadata.get("publisher") or metadata["publisher"].casefold() == "bookforge":
        metadata["publisher"] = metadata["series"]
    if not metadata.get("author") or metadata["author"].casefold() == "bookforge":
        metadata["author"] = "ElanvitalAI"
    metadata["style"] = style
    metadata["bookforge_credit"] = ""
    for key, value in list(metadata.items()):
        if key.lower() in ("colophon", "credit", "credits") and isinstance(value, str) and "bookforge" in value.lower():
            metadata[key] = ""
    write_json(metadata_path, metadata)
    if chapters:
        for entry, content in chapters:
            (project / "chapters" / entry["file"]).write_text(content, encoding="utf-8")
        write_json(outline, {"chapters": [entry for entry, _ in chapters]})


def qc_report(project, result):
    path = project / "gate-report.json"
    if not path.is_file():
        return {}
    result["gate_report"] = str(path)
    return json.loads(path.read_text(encoding="utf-8"))


def render_book(project, engine, result):
    pdf = project / "final" / f"{project.name}.pdf"
    pdf.unlink(missing_ok=True)

    def build_and_check():
        (project / "gate-report.json").unlink(missing_ok=True)
        result["gate_report"] = None
        code, detail = run_script("build.py", project, engine=engine)
        if code:
            raise ValueError("Bookforge build failed: " + detail)
        code, _ = run_script("qc_gate.py", project, engine=engine)
        report = qc_report(project, result)
        return code == 0 and report.get("pass") is True, report

    passed, report = build_and_check()
    if not passed:
        run_script("refit.py", project, engine=engine, timeout=240)
        passed, report = build_and_check()
    result["qc_pass"] = passed
    if not passed:
        failed = {gate for gate, status in report.get("gates", {}).items() if status.get("ok") is False}
        for detail in report.get("fails", []):
            match = re.match(r"^(G[\d]+[\w-]*)\b", detail)
            if match:
                failed.add(match[1])
        raise ValueError("Bookforge QC failed. Failing gates: " + (", ".join(sorted(failed)) or "unavailable"))

    if report.get("final") != str(pdf) or not pdf.is_file():
        raise ValueError("Bookforge QC passed but the final PDF is missing")
    import pymupdf

    with pymupdf.open(pdf) as document:
        pages = document.page_count
    if pages < 1:
        raise ValueError("Bookforge PDF contains no pages")
    result.update(ok=True, pdf=str(pdf), pages=pages)


def render_existing(project, request, engine, result):
    with TemporaryDirectory(prefix=".bookforge-stage-", dir=project) as temporary:
        stage_root = Path(temporary)
        staged = stage_root / project.name

        def exclude_work_files(directory, _names):
            if Path(directory) == project:
                return {stage_root.name, ".bookforge-render.lock", "draft", "final", "gate-report.json"}
            return set()

        shutil.copytree(project, staged, ignore=exclude_work_files)
        metadata_path = staged / "book.json"
        original = json.loads(metadata_path.read_text(encoding="utf-8"))
        metadata = original.copy()
        metadata.setdefault("series", request.get("series") or original.get("title") or request.get("title") or project.name)
        metadata.setdefault("bookforge_credit", "")
        render_metadata = {"title": project.name, "author": "ElanvitalAI", **metadata}
        for key in METADATA:
            if key not in metadata and request.get(key):
                render_metadata[key] = request[key]
        render_metadata.update(style=request["style"], bookforge_credit="")
        write_json(metadata_path, render_metadata)

        staged_result = result.copy()
        try:
            render_book(staged, engine, staged_result)
        finally:
            draft = staged / "draft" / "book.pdf"
            if not staged_result["ok"] and draft.is_file():
                retained = project / "draft" / draft.name
                retained.parent.mkdir(exist_ok=True)
                draft.replace(retained)
            report = staged / "gate-report.json"
            result["gate_report"] = None
            result["qc_pass"] = staged_result["qc_pass"]
            if report.is_file():
                final_report = project / report.name
                data = json.loads(report.read_text(encoding="utf-8"))
                if staged_result["ok"]:
                    data["final"] = str(project / "final" / Path(staged_result["pdf"]).name)
                write_json(final_report, data)
                result["gate_report"] = str(final_report)

        pdf = Path(staged_result["pdf"])
        final_pdf = project / "final" / pdf.name
        final_pdf.parent.mkdir(exist_ok=True)
        if metadata != original:
            write_json(project / "book.json", metadata)
        pdf.replace(final_pdf)
        result.update(ok=True, pdf=str(final_pdf), pages=staged_result["pages"])


def render(request, engine=ENGINE):
    result = dict(ok=False, pdf=None, pages=0, qc_pass=False, gate_report=None, book_dir=None)
    try:
        if not isinstance(request, dict) or set(request) - {"manuscript", "outDir", "style", *METADATA}:
            raise ValueError("Input does not match the Bookforge request schema")
        out_dir = Path(request.get("outDir", ""))
        manuscript = Path(request.get("manuscript", ""))
        if not out_dir.is_absolute() or not manuscript.is_absolute():
            raise ValueError("Bookforge requires absolute manuscript and outDir paths")
        existing = manuscript.is_dir()
        project = (manuscript if existing else out_dir / "book").resolve()
        result["book_dir"] = str(project)
        if request.get("style") not in STYLES or any(
            not isinstance(request[key], str) or "\x00" in request[key] for key in METADATA if key in request
        ):
            raise ValueError("Input does not match the Bookforge request schema")
        if existing:
            if not (project / "outline.json").is_file():
                raise ValueError("Book directory must contain outline.json")
        elif not manuscript.is_file() or manuscript.suffix.lower() != ".md":
            raise ValueError("Manuscript must be an existing Markdown file or Bookforge book directory")
        missing = check_dependencies()
        if missing:
            raise ValueError(missing)

        project.mkdir(parents=True, exist_ok=True)
        with (project / ".bookforge-render.lock").open("a+b") as lock:
            try:
                if os.name == "nt":
                    import msvcrt

                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                    raise
                raise ValueError("Book directory is in use by another run") from None
            if existing:
                render_existing(project, request, engine, result)
            else:
                prepare_book(project, manuscript, request, engine)
                render_book(project, engine, result)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError, subprocess.TimeoutExpired) as error:
        result["why"] = str(error)
    return result


def main():
    newer = python_310()
    if newer:
        os.execv(newer, [newer, *sys.argv])
    parser = argparse.ArgumentParser()
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--probe", action="store_true")
    command.add_argument("--input")
    args = parser.parse_args()
    if sys.version_info < (3, 10):
        why = "Python 3.10 or newer is required for Bookforge."
        result = {"ok": False, "why": why} if args.probe else {
            "ok": False, "pdf": None, "pages": 0, "qc_pass": False, "gate_report": None,
            "book_dir": None, "why": why,
        }
    elif args.probe:
        try:
            why = check_dependencies()
        except (OSError, subprocess.TimeoutExpired) as error:
            why = str(error)
        result = {"ok": why is None, "why": why}
    else:
        try:
            request = json.loads(args.input)
        except ValueError:
            request = None
        engine = ENGINE
        if os.environ.get("NODE_ENV") == "test" and os.environ.get("BOOKFORGE_ENGINE_DIR"):
            engine = Path(os.environ["BOOKFORGE_ENGINE_DIR"])
        result = render(request, engine)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
