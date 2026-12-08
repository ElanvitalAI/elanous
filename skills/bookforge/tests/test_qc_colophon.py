import importlib.util
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "vendor" / "bookforge" / "scripts"


def load_gate():
    sys.path.insert(0, str(SCRIPTS))
    try:
        spec = importlib.util.spec_from_file_location("qc_gate_colophon", SCRIPTS / "qc_gate.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.remove(str(SCRIPTS))


@unittest.skipUnless(importlib.util.find_spec("fitz") or importlib.util.find_spec("pymupdf"), "PyMuPDF is required for qc_gate")
class ColophonTest(unittest.TestCase):
    def test_unbranded_colophon_is_the_colophon(self):
        gate = load_gate()
        page = "주간 R&D 취합 보고 · 엘라누스 주간 R&D 취합 기관 ·  발행\n본 보고서의 수치·인용은 본문 표기 출처를 따르며, 무단 전재를 금합니다.\n"
        self.assertTrue(gate._is_colophon_text(page, "주간 R&D 취합 보고"))

    def test_short_last_body_page_that_mentions_issue_stays_body(self):
        gate = load_gate()
        page = "발행 일정\n다음 주 발행 일정을 확인합니다.\n5\n"
        self.assertFalse(gate._is_colophon_text(page, "주간 R&D 취합 보고"))
        self.assertFalse(gate._is_colophon_text("주간 R&D 취합 보고 발행 일정 안내\n", "주간 R&D 취합 보고"))


if __name__ == "__main__":
    unittest.main()
