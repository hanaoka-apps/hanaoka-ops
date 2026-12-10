"""scripts/check_fujin_sync.py（fujin/ が画面の元ファイルと一致しているかの確認）のテスト。"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import check_fujin_sync as c  # noqa: E402


class CheckFujinSyncTests(unittest.TestCase):
    def test_results_production_comes_from_html_tpl(self):
        html = c.results_production_html()
        self.assertTrue(html.lstrip().startswith(b"<!DOCTYPE html>"))

    def test_expected_files_cover_static_and_shell(self):
        files = c.expected_files()
        self.assertIn("FUJIN.html", files)
        self.assertIn("results_production.html", files)
        for p in c.STATIC.rglob("*"):
            if p.is_file():
                self.assertIn(p.relative_to(c.STATIC).as_posix(), files)
        self.assertFalse(c.NOT_PUBLISHED & set(files))

    def test_line_endings_are_not_a_difference(self):
        self.assertEqual(c.normalize(b"a\r\nb\n"), b"a\nb\n")


if __name__ == "__main__":
    unittest.main()
