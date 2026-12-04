"""scripts/exchange_rate_history_build.py のテスト（数値は架空）。
実行: python -m unittest tests.test_exchange_rate_history_build"""
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('exchange_rate_history_build', ROOT / 'scripts/exchange_rate_history_build.py')
T = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(T)

ROWS = [
    ('銀行公表の対顧客外国為替相場（月中平均）', None, None, None, None, None, None, None),
    (None,) * 8,
    ('年月', None, '米ドル（USD）', None, None, 'ユーロ（EUR）', None, None),
    ('年', '月', 'TTB', 'TTS', 'TTM', 'TTB', 'TTS', 'TTM'),
    (2020, 1, 100.0, 102.0, 101.0, 120.5, 123.5, 122.0),
    (2020, 2, '101.10', '103.10', None, None, None, None),   # 文字の数字・ユーロ欠け
    ('注', '1', None, None, None, None, None, None),         # 注記の行は飛ばす
]


class ReadTest(unittest.TestCase):
    def test_read(self):
        cur, months = T.read_rows(ROWS)
        self.assertEqual(cur, ['USD', 'EUR'])
        self.assertEqual(months[0], {'ym': '2020-01', 'USD': [100.0, 102.0], 'EUR': [120.5, 123.5]})
        self.assertEqual(months[1], {'ym': '2020-02', 'USD': [101.1, 103.1]})
        self.assertEqual(len(months), 2)

    def test_no_header(self):
        with self.assertRaises(T.InputError):
            T.read_rows([('a', 'b', 'c', 'd')])

    def test_ttb_over_tts(self):
        bad = ROWS[:4] + [(2020, 1, 105.0, 102.0, None, 120.0, 123.0, None)]
        with self.assertRaises(T.InputError):
            T.read_rows(bad)

    def test_merge(self):
        old = {'currencies': ['USD'], 'months': [{'ym': '2019-12', 'USD': [99.0, 101.0]}, {'ym': '2020-01', 'USD': [1.0, 2.0]}]}
        cur, months = T.read_rows(ROWS)
        c2, m2 = T.merge(old, cur, months)
        self.assertEqual(c2, ['USD', 'EUR'])
        self.assertEqual([m['ym'] for m in m2], ['2019-12', '2020-01', '2020-02'])
        self.assertEqual(m2[1]['USD'], [100.0, 102.0])   # 同じ月は新しい値


if __name__ == '__main__':
    unittest.main()
