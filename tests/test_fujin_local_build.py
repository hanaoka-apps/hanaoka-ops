"""RPA専用機で FUJIN 日次ビルドを動かすための部品のテスト（見本のファイルだけを使う）。"""
import importlib.util
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


DSM = load("download_shared_masters")
UPLOAD = load("upload_fujin_data")
LOCAL = load("fujin_local_build")


class DownloadFromDirTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.shared = Path(self.tmp.name) / "shared"
        self.data = Path(self.tmp.name) / "data"
        self.shared.mkdir()
        self.data.mkdir()
        DSM.LOCAL_DIR = self.shared

    def tearDown(self):
        DSM.LOCAL_DIR = None
        self.tmp.cleanup()

    def test_copies_file_and_reports_missing(self):
        (self.shared / "売上明細出力.csv").write_text("見本", encoding="utf-8")
        self.assertTrue(DSM.download_file("", "売上明細出力.csv", self.data, required=True))
        self.assertEqual((self.data / "売上明細出力.csv").read_text(encoding="utf-8"), "見本")
        self.assertFalse(DSM.download_file("", "無いファイル.csv", self.data, required=False))
        self.assertFalse(any(p.suffix == ".part" for p in self.data.iterdir()))

    def test_standard_cost_folder_and_modified_time(self):
        folder = self.shared / "standard-cost"
        folder.mkdir()
        (folder / "standard_cost_202611.txt").write_text("x", encoding="utf-8")
        (folder / "メモ.txt").write_text("x", encoding="utf-8")
        self.assertEqual(DSM.list_standard_cost_files(""), [("standard-cost/standard_cost_202611.txt", "standard_cost_202611.txt")])
        self.assertTrue(DSM.download_file("", "standard_cost_202611.txt", self.data, False, remote_path="standard-cost/standard_cost_202611.txt"))
        when = time.mktime((2026, 12, 9, 15, 16, 0, 0, 0, -1))
        os.utime(folder / "standard_cost_202611.txt", (when, when))
        self.assertRegex(DSM.get_file_last_modified("", "standard-cost/standard_cost_202611.txt"), r"^2026-12-09 \d\d:16$")
        self.assertEqual(DSM.get_file_last_modified("", "無い.csv"), "")

    def test_missing_cost_folder_falls_back_to_legacy_names(self):
        (self.shared / "品目別積上原価一覧表202610.csv").write_text("x", encoding="utf-8")
        self.assertEqual(DSM.list_standard_cost_files(""), [("品目別積上原価一覧表202610.csv", "品目別積上原価一覧表202610.csv")])


class UploadToDirTests(unittest.TestCase):
    def test_places_file_and_skips_when_same(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "item_history.json"
            dest_dir = Path(tmp) / "shared"
            dest_dir.mkdir()
            src.write_text('{"a": 1}', encoding="utf-8")
            self.assertTrue(UPLOAD.copy_to_dir(src, dest_dir, "item_history.json"))
            dest = dest_dir / "item_history.json"
            self.assertEqual(dest.read_text(encoding="utf-8"), '{"a": 1}')
            old = time.time() - 3600
            os.utime(dest, (old, old))
            self.assertTrue(UPLOAD.copy_to_dir(src, dest_dir, "item_history.json"))
            self.assertAlmostEqual(dest.stat().st_mtime, old, delta=2)  # 同じ中身なので置き直していない
            src.write_text('{"a": 2}', encoding="utf-8")
            self.assertTrue(UPLOAD.copy_to_dir(src, dest_dir, "item_history.json"))
            self.assertEqual(dest.read_text(encoding="utf-8"), '{"a": 2}')
            self.assertFalse(UPLOAD.copy_to_dir(Path(tmp) / "無い.json", dest_dir, "無い.json"))


class CheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.shared = base / "shared"
        self.work = base / "work"
        (self.shared / "_rpa_queue" / "pending").mkdir(parents=True)
        (self.shared / "_rpa_queue" / "running").mkdir(parents=True)
        self.args = type("Args", (), {"repo": str(ROOT), "ref": "HEAD", "min_interval": 60})()
        patcher = patch.object(LOCAL, "load_download_module", return_value=DSM)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.tmp.cleanup()

    def pending(self):
        return list((self.shared / "_rpa_queue" / "pending").glob("*_fujin_build_*.json"))

    def set_last_start(self, minutes_ago):
        LOCAL.write_state(self.work, {"lastStartedAt": (LOCAL.now_jst() - timedelta(minutes=minutes_ago)).isoformat()})

    def test_queues_when_input_changed_after_last_build(self):
        self.set_last_start(90)
        (self.shared / "受注明細出力.csv").write_text("x", encoding="utf-8")
        LOCAL.check(self.args, self.shared, self.work)
        files = self.pending()
        self.assertEqual(len(files), 1)
        body = json.loads(files[0].read_text(encoding="utf-8"))
        self.assertEqual(body["job"], "fujin_build")
        self.assertIn("受注明細出力.csv", body["requestedBy"])
        # すでに待っていれば、もう置かない
        LOCAL.check(self.args, self.shared, self.work)
        self.assertEqual(len(self.pending()), 1)

    def test_skips_within_interval_and_ignores_outputs(self):
        self.set_last_start(10)
        (self.shared / "受注明細出力.csv").write_text("x", encoding="utf-8")
        LOCAL.check(self.args, self.shared, self.work)
        self.assertEqual(self.pending(), [])
        self.set_last_start(90)
        os.utime(self.shared / "受注明細出力.csv", (time.time() - 7200, time.time() - 7200))
        (self.shared / "value_analysis.json").write_text("{}", encoding="utf-8")   # ビルド自身の出力は見ない
        (self.shared / "dashboard_facts.json").write_text("{}", encoding="utf-8")
        LOCAL.check(self.args, self.shared, self.work)
        self.assertEqual(self.pending(), [])

    def test_watched_names_match_actions_watch(self):
        names = {n for n in (set(DSM.REQUIRED_FILES) | set(DSM.OPTIONAL_FILES)) - LOCAL.NOT_WATCHED}
        self.assertIn("売上明細出力.csv", names)
        self.assertIn("受注明細出力.csv", names)
        self.assertNotIn("value_analysis.json", names)
        watch = load("watch_shared_masters")
        self.assertEqual(watch.NOT_WATCHED, LOCAL.NOT_WATCHED)


class JobDefinitionTests(unittest.TestCase):
    def test_rpa_jobs_define_fujin_build(self):
        defs = json.loads((ROOT / "scripts" / "rpa_jobs.json").read_text(encoding="utf-8"))
        self.assertEqual(defs["jobs"]["fujin_build"]["after"], "fujin_build")
        self.assertEqual(defs["jobs"]["sales_master"]["followUp"], "fujin_build")
        self.assertEqual(defs["jobs"]["fujin_source"]["followUp"], "fujin_build")
        times = sorted(s["time"] for s in defs["schedules"] if s["job"] == "fujin_build")
        self.assertEqual(times, ["03:30", "16:30"])
        for key in ("from", "to"):
            datetime.strptime(defs["fujinWatch"][key], "%H:%M")


if __name__ == "__main__":
    unittest.main()
