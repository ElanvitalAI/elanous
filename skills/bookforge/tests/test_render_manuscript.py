import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

RENDERER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RENDERER))
import render_manuscript as manuscript


FAKE_ENGINE = """
import json
from pathlib import Path
import sys

step = Path(sys.argv[0]).stem
book = Path(sys.argv[1])
with (book / "calls").open("a") as calls:
    print(step, file=calls)
if step == "scaffold":
    flags = dict(zip(sys.argv[2::2], sys.argv[3::2]))
    (book / "chapters").mkdir()
    (book / "scaffold-flags").write_text(" ".join(sys.argv[2:]))
    (book / "book.json").write_text(json.dumps({
        "title": flags["--title"], "style": flags["--style"],
        "series": "BOOKFORGE DEFAULT", "credit": "Typeset by Bookforge",
    }))
elif step == "build":
    draft = book / "draft" / "book.pdf"
    draft.parent.mkdir(exist_ok=True)
    draft.write_bytes(b"%PDF-draft")
elif step == "qc_gate":
    mode_file = book / "mode"
    mode = mode_file.read_text() if mode_file.exists() else "pass"
    passed = mode in ("pass", "missing-pdf") or (mode == "refit" and (book / "refitted").exists())
    report = {"pass": passed, "steps": (book / "calls").read_text().splitlines(),
              "rendered_metadata": json.loads((book / "book.json").read_text()), "gates": {"G07": {"ok": passed}, "G14-A": {"ok": passed}}}
    if passed and mode != "missing-pdf":
        final = book / "final" / (book.name + ".pdf")
        final.parent.mkdir(exist_ok=True)
        final.write_bytes(b"%PDF-fixture")
        report["final"] = str(final)
    (book / "gate-report.json").write_text(json.dumps(report))
    sys.exit(0 if passed else 1)
elif step == "refit":
    with (book / "refitted").open("x"):
        pass
"""


class ManuscriptTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.engine = self.root / "fake-engine"
        scripts = self.engine / "scripts"
        scripts.mkdir(parents=True)
        for step in ("scaffold", "build", "qc_gate", "refit"):
            (scripts / f"{step}.py").write_text(FAKE_ENGINE)
        document = MagicMock()
        document.__enter__.return_value = SimpleNamespace(page_count=3)
        deps = patch.object(manuscript, "check_dependencies", return_value=None)
        pymupdf = patch.dict(sys.modules, {"pymupdf": SimpleNamespace(open=MagicMock(return_value=document))})
        for mock in (deps, pymupdf):
            mock.start()
            self.addCleanup(mock.stop)

    def render(self, source, **kwargs):
        return manuscript.render({"manuscript": str(source), "outDir": str(self.root / "output"),
                                  "style": "business", **kwargs}, self.engine)

    def existing_book(self, mode):
        book = self.root / "existing"
        book.mkdir()
        (book / "outline.json").write_text('{"chapters":[]}')
        (book / "book.json").write_text(json.dumps({
            "title": "Existing", "series": "User Series", "style": "business",
            "bookforge_credit": "User credit", "colophon": "User colophon",
        }))
        (book / "mode").write_text(mode)
        return book

    @unittest.skipUnless(importlib.util.find_spec("markdown_it"), "markdown-it-py is required for Markdown splitting")
    def test_markdown_split_series_and_scaffold_once(self):
        source = self.root / "manuscript.md"
        source.write_text("Preface.\n\n# First\n\nFirst body.\n\n```md\n# Code title\n## Code section\n```\n\n"
                          "# Second\n\nSecond body. More detail.\n\n## Details\n")
        result = self.render(source, series="Proposal Library")
        self.assertTrue(result["ok"], result)
        book = Path(result["book_dir"])
        outline = json.loads((book / "outline.json").read_text())
        self.assertEqual(outline, {"chapters": [
            {"file": "ch-01.md", "title": "First", "summary": "Preface.", "toc_line": "Preface."},
            {"file": "ch-02.md", "title": "Second", "summary": "Second body. More detail.", "toc_line": "Second body."},
        ]})
        self.assertIn("\n# Code title\n## Code section\n", (book / "chapters/ch-01.md").read_text())
        self.assertIn("\n### Details\n", (book / "chapters/ch-02.md").read_text())
        self.assertEqual(json.loads((book / "book.json").read_text())["series"], "Proposal Library")
        self.assertTrue(self.render(source)["ok"])
        metadata = json.loads((book / "book.json").read_text())
        self.assertEqual((metadata["series"], metadata["credit"], metadata["bookforge_credit"]), ("First", "", ""))
        self.assertEqual((book / "calls").read_text().splitlines().count("scaffold"), 1)

    @unittest.skipUnless(importlib.util.find_spec("markdown_it"), "markdown-it-py is required for Markdown splitting")
    def test_pictures_beside_the_manuscript_go_into_the_book_and_a_missing_one_is_named(self):
        import hashlib
        folder = self.root / "src"
        (folder / "img").mkdir(parents=True)
        (folder / "one.png").write_bytes(b"PNG1")
        (folder / "img" / "two two.jpg").write_bytes(b"JPG2")
        (folder / "three.png").write_bytes(b"PNG3")
        outside = self.root / "secret.png"
        outside.write_bytes(b"SECRET")
        try:
            (folder / "link.png").symlink_to(outside)
        except OSError:
            pass  # no links on this system: the case below is then simply a missing file
        name = lambda data, ext: "pic-" + hashlib.sha256(data).hexdigest()[:16] + ext
        one, two, three = name(b"PNG1", ".png"), name(b"JPG2", ".jpg"), name(b"PNG3", ".png")
        # the person already has a file of that very name with other bytes in the output folder: it is never written over
        assets = self.root / "output" / "book" / "assets"
        assets.mkdir(parents=True)
        (assets / one).write_bytes(b"THE PERSON'S OWN FILE")
        source = folder / "manuscript.md"
        source.write_text("# First\n\n![One](one.png)\n\nText with ![Two](img/two%20two.jpg \"출처: 나\") inside.\n\n"
                          "![Gone](gone.png)\n\n![Out](../secret.png)\n\n![Link](link.png)\n\n![Net](https://example.test/a/net.png?x=1)\n\n"
                          "```md\n![code](code.png)\n```\n\n- item ![One again](one.png)\n- next ![Lost](lost.png)\n\n"
                          "> quoted ![Three][fig]\n\nBy name ![Nowhere][none] and ![fig] end.\n\n[fig]: three.png\n")
        result = self.render(source)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["missing_pictures"], ["gone.png", "secret.png", "link.png", "net.png", "lost.png"])
        book = Path(result["book_dir"])
        own = one[:-4] + "-2.png"
        self.assertEqual(sorted(p.name for p in (book / "assets").iterdir()), sorted([one, own, two, three]))
        self.assertEqual((book / "assets" / one).read_bytes(), b"THE PERSON'S OWN FILE")
        self.assertEqual((book / "assets" / own).read_bytes(), b"PNG1")
        import re
        chapter = re.sub(r"\n{3,}", "\n\n", (book / "chapters/ch-01.md").read_text())   # how many empty lines stand between blocks does not matter
        self.assertIn(f"\n![One](../assets/{own})\n", chapter)
        self.assertIn(f"Text with  inside.\n\n![Two](../assets/{two} \"출처: 나\")\n", chapter)
        self.assertIn("![code](code.png)", chapter)
        # inside a list or a quote: lifted to its own paragraph after that block, never left where the engine drops it
        self.assertIn(f"- item \n- next \n\n![One again](../assets/{own})\n", chapter)
        self.assertIn(f"> quoted \n\n![Three](../assets/{three})\n", chapter)
        # by name: found ones are placed; a name nobody defined stays as the person wrote it
        self.assertIn(f"By name ![Nowhere][none] and  end.\n\n![fig](../assets/{three})\n", chapter)
        for gone in ("gone.png", "secret.png", "link.png", "example.test", "lost.png"):
            self.assertNotIn(gone, chapter.replace("![code](code.png)", ""))
        # a second run with the same pictures uses the same files
        self.assertTrue(self.render(source)["ok"])
        self.assertEqual(sorted(p.name for p in (book / "assets").iterdir()), sorted([one, own, two, three]))

    @unittest.skipUnless(importlib.util.find_spec("markdown_it"), "markdown-it-py is required for Markdown splitting")
    def test_without_an_author_the_book_carries_no_name(self):
        source = self.root / "manuscript.md"
        source.write_text("# First\n\nBody.\n")
        result = self.render(source)
        self.assertTrue(result["ok"], result)
        book = Path(result["book_dir"])
        self.assertNotIn("author", json.loads((book / "book.json").read_text()))
        self.assertNotIn("--author", (book / "scaffold-flags").read_text())
        self.assertNotIn("author", json.loads((book / "gate-report.json").read_text())["rendered_metadata"])
        named = manuscript.render({"manuscript": str(source), "outDir": str(self.root / "named"), "style": "business", "author": "Kim"}, self.engine)
        self.assertEqual(json.loads((Path(named["book_dir"]) / "book.json").read_text())["author"], "Kim")

    def test_the_three_styles_print_no_default_name_or_report_number(self):
        vendor = RENDERER / "vendor" / "bookforge"
        for path in ("styles/business/theme.typ", "styles/practical/theme.typ", "templates/base.typ", "styles/insight/theme.html"):
            text = (vendor / path).read_text(encoding="utf-8")
            self.assertNotIn('author: meta.at("author", default: "bookforge")', text, path)   # the PDF's own properties
            self.assertNotIn('[#meta.at("author", default: "bookforge")', text, path)       # cover line
            self.assertNotIn('· #meta.at("author", default: "bookforge")', text, path)      # imprint
        self.assertNotIn("ElanvitalAI", (RENDERER / "render_manuscript.py").read_text())
        self.assertNotIn('book.get("author", "bookforge")', (vendor / "scripts/build_html.py").read_text(encoding="utf-8"))
        business = (vendor / "styles/business/theme.typ").read_text(encoding="utf-8")
        self.assertIn('default: if "author" in meta { "REPORT 01" } else { "" }', business)

    def test_existing_book_refits_once_without_scaffold(self):
        book = self.existing_book("refit")
        (book / ".bookforge-render.lock").touch()
        final = book / "final" / "existing.pdf"
        final.parent.mkdir()
        final.write_bytes(b"%PDF-previous")
        result = self.render(book, title="Updated title", style="practical")
        self.assertEqual(final.read_bytes(), b"%PDF-fixture")
        self.assertEqual(result, {"ok": True, "pdf": str(book / "final/existing.pdf"), "pages": 3, "qc_pass": True,
                                  "gate_report": str(book / "gate-report.json"), "book_dir": str(book)})
        self.assertEqual((book / "outline.json").read_text(), '{"chapters":[]}')
        metadata = json.loads((book / "book.json").read_text())
        self.assertEqual((metadata["title"], metadata["series"], metadata["style"]),
                         ("Existing", "User Series", "business"))
        self.assertEqual((metadata["bookforge_credit"], metadata["colophon"]), ("User credit", "User colophon"))
        report = json.loads((book / "gate-report.json").read_text())
        self.assertEqual(report["final"], result["pdf"])
        self.assertEqual(report["rendered_metadata"]["bookforge_credit"], "")
        self.assertEqual(report["rendered_metadata"]["series"], "User Series")
        self.assertEqual(report["rendered_metadata"]["style"], "practical")
        self.assertEqual(report["steps"], ["build", "qc_gate", "refit", "build", "qc_gate"])
        self.assertEqual(list(book.glob(".bookforge-stage-*")), [])

    def test_exhausted_qc_reports_gate_ids(self):
        book = self.existing_book("fail")
        final = book / "final" / "existing.pdf"
        final.parent.mkdir()
        final.write_bytes(b"%PDF-previous")
        original_metadata = (book / "book.json").read_bytes()
        result = self.render(book, series="Request Series")
        self.assertEqual(final.read_bytes(), b"%PDF-previous")
        self.assertEqual((book / "book.json").read_bytes(), original_metadata)
        self.assertFalse(result["ok"])
        self.assertFalse(result["qc_pass"])
        self.assertEqual((book / "draft" / "book.pdf").read_bytes(), b"%PDF-draft")
        self.assertIsNone(result["pdf"])
        self.assertEqual(result["pages"], 0)
        self.assertEqual(result["why"], "Bookforge QC failed. Failing gates: G07, G14-A")
        report = json.loads((book / "gate-report.json").read_text())
        self.assertEqual(report["steps"], ["build", "qc_gate", "refit", "build", "qc_gate"])


    def test_passing_report_without_pdf_preserves_qc_status(self):
        book = self.existing_book("missing-pdf")
        result = self.render(book)
        self.assertFalse(result["ok"])
        self.assertTrue(result["qc_pass"])
        self.assertIsNone(result["pdf"])
        report = json.loads((book / "gate-report.json").read_text())
        self.assertEqual(report["steps"], ["build", "qc_gate"])

    def test_probe_without_fcntl_reports_missing_typst(self):
        script = """
import builtins
import runpy
import sys
import render_app_docs

render_app_docs.find_typst = lambda: None
original_import = builtins.__import__
def hide_fcntl(name, *args, **kwargs):
    if name == "fcntl":
        raise ModuleNotFoundError(name)
    return original_import(name, *args, **kwargs)
builtins.__import__ = hide_fcntl
sys.argv = ["render_manuscript.py", "--probe"]
runpy.run_path(sys.argv[0], run_name="__main__")
"""
        result = subprocess.run([sys.executable, "-c", script], cwd=RENDERER,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        payload = json.loads(result.stdout)
        self.assertFalse(payload["ok"])
        self.assertIn("Typst 0.14 or newer is required", payload["why"])
        self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
