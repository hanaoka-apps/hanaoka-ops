"""scripts/material_price_fetch.py のテスト（系列コード・値はすべて架空）。
実行: python -m unittest tests.test_material_price_fetch"""
import importlib.util
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('material_price_fetch', ROOT / 'scripts/material_price_fetch.py')
T = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(T)
NOW = datetime(2030, 3, 10, 9, 0, tzinfo=T.JST)

SETTINGS = {
    'startMonth': '2029-10',
    'series': [
        {'code': 'TEST_A001', 'name': '架空の板', 'group': '鋼材', 'note': 'テスト', 'featured': True},
        {'code': 'TEST_B002', 'name': '架空のゴム', 'group': '副資材'},
    ],
}


def resp(rows, status=200, msgid='M181000I', nextpos=None):
    return {'STATUS': status, 'MESSAGEID': msgid, 'MESSAGE': 'テスト', 'NEXTPOSITION': nextpos, 'RESULTSET': rows}


def row(code, dates, vals, freq='MONTHLY', lu=20300305):
    return {'SERIES_CODE': code, 'NAME_OF_TIME_SERIES_J': 'x', 'UNIT_J': '2020年=100', 'FREQUENCY': freq,
            'LAST_UPDATE': lu, 'VALUES': {'SURVEY_DATES': dates, 'VALUES': vals}}


GOOD = resp([
    row('TEST_A001', [202910, 202911, 202912, 203001], [100.0, 101.5, None, 103.25]),
    row('TEST_B002', [202911, 202912, 203001], [90, 91, 92], lu=20300212),
])


def settings_file(d, s=SETTINGS):
    p = Path(d) / 'settings.json'
    p.write_text(json.dumps(s, ensure_ascii=False), encoding='utf-8')
    return p


class SettingsTest(unittest.TestCase):
    def test_ok(self):
        with tempfile.TemporaryDirectory() as d:
            s = T.load_settings(settings_file(d))
        self.assertEqual(s['startMonth'], '2029-10')
        self.assertEqual(s['series'][1]['note'], '')
        self.assertFalse(s['series'][1]['featured'])

    def test_bad_code(self):
        for code in ["PR01'TEST_A001", 'a', '', 'ab cd']:
            with tempfile.TemporaryDirectory() as d:
                p = settings_file(d, {'series': [{'code': code, 'name': 'x'}]})
                with self.assertRaises(T.ConfigError):
                    T.load_settings(p)

    def test_comment(self):
        with tempfile.TemporaryDirectory() as d:
            s = T.load_settings(settings_file(d, {**SETTINGS, 'comment': {'month': '2030-01', 'text': ' 架空のひとこと ', 'by': '購買'}}))
            self.assertEqual(s['comment'], {'month': '2030-01', 'text': '架空のひとこと', 'by': '購買'})
            for bad in [{'month': '2030-01'}, {'month': '2030-13', 'text': 'x'}, {'month': '2030-01', 'text': 'x' * 401}, 'x']:
                with self.assertRaises(T.ConfigError):
                    T.load_settings(settings_file(d, {**SETTINGS, 'comment': bad}))
            self.assertIsNone(T.load_settings(settings_file(d))['comment'])

    def test_duplicate_and_missing(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(T.ConfigError):
                T.load_settings(settings_file(d, {'series': [{'code': 'TEST_A001', 'name': 'x'}, {'code': 'TEST_A001', 'name': 'y'}]}))
            with self.assertRaises(T.ConfigError):
                T.load_settings(settings_file(d, {'series': []}))
            with self.assertRaises(T.ConfigError):
                T.load_settings(settings_file(d, {'startMonth': '2029-13', 'series': [{'code': 'TEST_A001', 'name': 'x'}]}))
            with self.assertRaises(T.ConfigError):
                T.load_settings(Path(d) / 'none.json')


class UrlTest(unittest.TestCase):
    def test_url(self):
        u = urlparse(T.build_url(['TEST_A001', 'TEST_B002'], '2029-10'))
        q = parse_qs(u.query)
        self.assertEqual(u.netloc, 'www.stat-search.boj.or.jp')
        self.assertEqual(q['db'], ['PR01'])
        self.assertEqual(q['code'], ['TEST_A001,TEST_B002'])
        self.assertEqual(q['startDate'], ['202910'])
        self.assertNotIn('startPosition', q)
        self.assertEqual(parse_qs(urlparse(T.build_url(['X_1'], '2029-10', 5)).query)['startPosition'], ['5'])


class ParseTest(unittest.TestCase):
    def test_parse(self):
        got, nxt = T.parse_response(GOOD)
        self.assertIsNone(nxt)
        self.assertEqual(got['TEST_A001']['points'], {'2029-10': 100.0, '2029-11': 101.5, '2030-01': 103.25})
        self.assertEqual(got['TEST_A001']['lastUpdate'], '2030-03-05')

    def test_errors(self):
        with self.assertRaises(T.ConfigError):
            T.parse_response(resp([], status=400, msgid='M181013E'))
        with self.assertRaises(T.FetchError):
            T.parse_response(resp([], status=503, msgid='M181091S'))
        with self.assertRaises(T.ConfigError):
            T.parse_response(resp([row('TEST_A001', [2029], [1.0], freq='ANNUAL')]))
        with self.assertRaises(T.FetchError):
            T.parse_response(resp([row('TEST_A001', [202910, 202911], [1.0])]))
        with self.assertRaises(T.FetchError):
            T.parse_response(resp([row('TEST_A001', [202910], ['1.0'])]))
        with self.assertRaises(T.FetchError):
            T.parse_response(resp([row('TEST_A001', [202913], [1.0])]))

    def test_next_position(self):
        calls = []
        pages = [resp([row('TEST_A001', [202910], [1.0])], nextpos=2), resp([row('TEST_B002', [202910], [2.0])])]
        def fake(url):
            calls.append(parse_qs(urlparse(url).query).get('startPosition'))
            return pages[len(calls) - 1]
        got = T.fetch_all({'startMonth': '2029-10', 'series': [{'code': 'TEST_A001'}, {'code': 'TEST_B002'}]}, fetch=fake)
        self.assertEqual(calls, [None, ['2']])
        self.assertEqual(set(got), {'TEST_A001', 'TEST_B002'})


class IndexTest(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as d:
            self.s = T.load_settings(settings_file(d))
        self.got, _ = T.parse_response(GOOD)

    def test_build(self):
        d = T.build_index(self.s, self.got, NOW)
        self.assertEqual(d['kind'], 'material_price_index')
        self.assertEqual(d['latestMonth'], '2030-01')
        self.assertEqual(d['lastUpdate'], '2030-03-05')
        a, b = d['series']
        self.assertEqual(a['start'], '2029-10')
        self.assertEqual(a['values'], [100.0, 101.5, None, 103.25])
        self.assertTrue(a['featured'])
        self.assertEqual(b['start'], '2029-11')            # 始まりが遅い系列はその月から
        self.assertEqual(b['values'], [90.0, 91.0, 92.0])
        self.assertIn('日本銀行', d['credit'])
        self.assertIsNone(d['comment'])

    def test_missing_series(self):
        del self.got['TEST_B002']
        with self.assertRaises(T.FetchError):
            T.build_index(self.s, self.got, NOW)

    def test_start_month_cuts(self):
        self.s['startMonth'] = '2029-12'
        a = T.build_index(self.s, self.got, NOW)['series'][0]
        self.assertEqual(a['start'], '2029-12')
        self.assertEqual(a['values'], [None, 103.25])


class RunTest(unittest.TestCase):
    def test_write_then_unchanged_then_new_month(self):
        with tempfile.TemporaryDirectory() as d:
            sp = settings_file(d)
            out = Path(d) / 'sub' / 'index.json'
            args = ['--settings', str(sp), '--out', str(out)]
            self.assertEqual(T.run(args, now=NOW, fetch=lambda u: GOOD), 0)
            first = json.loads(out.read_text(encoding='utf-8'))
            self.assertEqual(first['latestMonth'], '2030-01')
            # 次の日：値が同じなら書き直さない（取得時刻も前のまま）
            self.assertEqual(T.run(args, now=datetime(2030, 3, 11, tzinfo=T.JST), fetch=lambda u: GOOD), 0)
            self.assertEqual(json.loads(out.read_text(encoding='utf-8'))['fetchedAt'], first['fetchedAt'])
            # 新しい月が出たら書く
            newer = resp([row('TEST_A001', [202910, 203002], [100.0, 104.0]), row('TEST_B002', [202911, 203002], [90, 93])])
            self.assertEqual(T.run(args, now=datetime(2030, 4, 9, tzinfo=T.JST), fetch=lambda u: newer), 0)
            self.assertEqual(json.loads(out.read_text(encoding='utf-8'))['latestMonth'], '2030-02')
            # ひとことだけ変えても書き直す
            settings_file(d, {**SETTINGS, 'comment': {'month': '2030-02', 'text': '架空'}})
            self.assertEqual(T.run(args, now=datetime(2030, 4, 10, tzinfo=T.JST), fetch=lambda u: newer), 0)
            self.assertEqual(json.loads(out.read_text(encoding='utf-8'))['comment']['text'], '架空')

    def test_exit_codes(self):
        with tempfile.TemporaryDirectory() as d:
            sp = settings_file(d)
            out = Path(d) / 'index.json'
            def boom(u):
                raise T.FetchError('接続できません')
            self.assertEqual(T.run(['--settings', str(sp), '--out', str(out)], now=NOW, fetch=boom), 1)
            self.assertFalse(out.exists())
            self.assertEqual(T.run(['--out', str(out)], now=NOW, fetch=boom), 2)
            bad = resp([], status=400, msgid='M181013E')
            self.assertEqual(T.run(['--settings', str(sp), '--out', str(out)], now=NOW, fetch=lambda u: bad), 2)

    def test_shared_dir_and_saved_json(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d) / '_material_price'
            base.mkdir()
            settings_file(base)
            saved = Path(d) / 'saved.json'
            saved.write_text(json.dumps(GOOD), encoding='utf-8')
            self.assertEqual(T.run(['--shared-dir', d, '--json', str(saved)], now=NOW), 0)
            self.assertTrue((base / 'index.json').exists())


if __name__ == '__main__':
    unittest.main()
