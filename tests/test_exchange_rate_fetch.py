"""scripts/exchange_rate_fetch.py のテスト（通信しない。銀行ページは同じ形の見本 HTML を使う。数値は架空）。
実行: python -m unittest tests.test_exchange_rate_fetch"""
import importlib.util
import json
import tempfile
import unittest
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('exchange_rate_fetch', ROOT / 'scripts/exchange_rate_fetch.py')
T = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(T)


def page(asof='（2026年12月1日 午前11時00分 現在）', rows=None):
    """銀行ページと同じ形（th に「通貨（単位 コード）」、td に TTB・TTS）の見本"""
    rows = rows if rows is not None else [
        ('米ドル', 1, 'USD', '147.37', '148.50'),
        ('ユーロ', 1, 'EUR', '170.00', '172.80'),
        ('タイバーツ', 100, 'THB', '450.00', '466.00'),
        ('シンガポールドル', 1, 'SGD', '120.10', '121.76'),
    ]
    trs = ''.join(
        f'<tr>\n<th class="jsHeadY _t-left"><img src="x.gif" alt="" class="mr05"> {n}（{u} {c}）</th>\n'
        f'<td class="tRight">{b}</td>\n<td class="tRight">{s}</td>\n</tr>\n' for n, u, c, b, s in rows)
    html = (f'<html><body><p class="tRight">{asof}</p><table><thead><tr><th rowspan="2">通貨（通貨単位）</th>'
            f'<th colspan="2">為替レート（円）</th></tr><tr><th>外貨→円貨<br>（TTB）</th><th>円貨→外貨<br>（TTS）</th></tr>'
            f'</thead><tbody>{trs}</tbody></table></body></html>')
    return html.encode('cp932')


SETTINGS = {'currencies': ['USD', 'EUR', 'SGD'], 'markupExport': -0.01, 'markupImport': 0.01, 'minHour': 11}
HOLIDAYS_CSV = '国民の祝日・休日月日,国民の祝日・休日名称\n2026/11/3,文化の日\n2026/11/23,勤労感謝の日\n2027/1/1,元日\n2027/1/11,成人の日\n2027/5/3,憲法記念日\n2027/5/4,みどりの日\n2027/5/5,こどもの日\n'


class ParseTest(unittest.TestCase):
    def test_rates_and_unit(self):
        r = T.parse_rates(T.decode_html(page()))
        self.assertEqual(r['USD'], {'unit': 1, 'ttb': Decimal('147.37'), 'tts': Decimal('148.50')})
        self.assertEqual(r['THB']['unit'], 100)
        self.assertEqual(set(r), {'USD', 'EUR', 'THB', 'SGD'})

    def test_header_rows_ignored_and_no_table(self):
        with self.assertRaises(T.FetchError):
            T.parse_rates('<html><table><tr><th>通貨（通貨単位）</th><th>TTB</th><th>TTS</th></tr></table></html>')

    def test_as_of(self):
        self.assertEqual(T.parse_as_of(T.decode_html(page())), datetime(2026, 12, 1, 11, 0, tzinfo=T.JST))
        pm = T.parse_as_of('（2026年12月1日 午後3時05分 現在）')
        self.assertEqual((pm.hour, pm.minute), (15, 5))
        noon = T.parse_as_of('（2026年12月1日 午後12時00分 現在）')
        self.assertEqual(noon.hour, 12)
        with self.assertRaises(T.FetchError):
            T.parse_as_of('<p>現在</p>')


class CalcTest(unittest.TestCase):
    def test_check_values_from_memo(self):
        # 四捨五入の確認（架空の値）：147.37×0.99＝145.8963 → 145.90、148.50×1.01＝149.985 → 149.99（float だと 149.98 になりうる）
        self.assertEqual(T.internal_rates('147.37', '148.50', 1, -0.01, 0.01), (Decimal('145.90'), Decimal('149.99')))

    def test_per_100_units(self):
        exp, imp = T.internal_rates('450.00', '466.00', 100, -0.01, 0.01)
        self.assertEqual((exp, imp), (Decimal('4.46'), Decimal('4.71')))


class BusinessDayTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        p = Path(self.tmp.name) / 'syukujitsu.csv'
        p.write_bytes(HOLIDAYS_CSV.encode('cp932'))
        self.hol = T.load_holidays(p)

    def tearDown(self):
        self.tmp.cleanup()

    def test_first_business_day(self):
        self.assertEqual(T.first_business_day(2026, 12, self.hol), date(2026, 12, 1))   # 火曜
        self.assertEqual(T.first_business_day(2027, 1, self.hol), date(2027, 1, 4))     # 元日・銀行休業日・土日
        self.assertEqual(T.first_business_day(2027, 5, self.hol), date(2027, 5, 6))     # 土日＋連休
        self.assertEqual(T.first_business_day(2026, 11, self.hol), date(2026, 11, 2))   # 1日が日曜

    def test_cover(self):
        self.assertTrue(T.holidays_cover(self.hol, 2027))
        self.assertFalse(T.holidays_cover(self.hol, 2028))


class RunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / '_exchange_rate').mkdir()
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps(SETTINGS), encoding='utf-8')
        (self.dir / 'syukujitsu.csv').write_bytes(HOLIDAYS_CSV.encode('cp932'))
        self.html = self.dir / 'page.html'
        self.html.write_bytes(page())
        self.now = datetime(2026, 12, 1, 11, 30, tzinfo=T.JST)

    def tearDown(self):
        self.tmp.cleanup()

    def run_(self, *args, html=True, fetch=None):
        argv = ['--shared-dir', str(self.dir), '--today', '2026-12-01', *args]
        if html:
            argv += ['--html', str(self.html)]
        return T.run(argv, now=self.now, fetch=fetch or (lambda: self.fail('通信してはいけない')))

    def draft(self):
        return json.loads((self.dir / '_exchange_rate' / 'draft_2026-12.json').read_text(encoding='utf-8'))

    def test_writes_draft(self):
        code, msg = self.run_()
        self.assertEqual(code, 0)
        self.assertIn('USD 輸出145.90／輸入149.99', msg)
        d = self.draft()
        self.assertEqual((d['targetMonth'], d['validFrom'], d['validTo']), ('2026-12', '2026-12-01', '2026-12-31'))
        self.assertEqual(d['rateAsOf'], '2026-12-01T11:00:00+09:00')
        self.assertEqual([r['currency'] for r in d['rates']], ['USD', 'EUR', 'SGD'])   # 設定の通貨だけ・設定の順
        self.assertEqual(d['rates'][0], {'currency': 'USD', 'unit': 1, 'pubTTB': 147.37, 'pubTTS': 148.5,
                                         'exportRate': 145.9, 'importRate': 149.99})

    def test_existing_draft_not_overwritten(self):
        self.run_()
        (self.dir / '_exchange_rate' / 'draft_2026-12.json').write_text('{"keep": 1}', encoding='utf-8')
        code, msg = self.run_()
        self.assertEqual(code, 0)
        self.assertIn('もうあります', msg)
        self.assertEqual(self.draft(), {'keep': 1})
        self.run_('--force')
        self.assertEqual(self.draft()['kind'], 'exchange_rate_draft')

    def test_skip_when_not_first_business_day(self):
        argv = ['--shared-dir', str(self.dir), '--today', '2026-12-02', '--first-business-day-only',
                '--holidays', str(self.dir / 'syukujitsu.csv')]
        code, msg = T.run(argv, now=self.now, fetch=lambda: self.fail('通信してはいけない'))
        self.assertEqual(code, 0)
        self.assertIn('対象日ではありません', msg)
        self.assertFalse((self.dir / '_exchange_rate' / 'draft_2026-12.json').exists())

    def test_first_business_day_fetches(self):
        code, _ = self.run_('--first-business-day-only', '--holidays', str(self.dir / 'syukujitsu.csv'),
                            html=False, fetch=lambda: T.decode_html(page()))
        self.assertEqual(code, 0)
        self.assertEqual(self.draft()['rates'][0]['exportRate'], 145.9)

    def test_holidays_required_and_year_covered(self):
        with self.assertRaises(T.ConfigError):
            self.run_('--first-business-day-only')
        (self.dir / 'old.csv').write_bytes('2025/1/1,元日\n'.encode('cp932'))
        with self.assertRaises(T.ConfigError):
            self.run_('--first-business-day-only', '--holidays', str(self.dir / 'old.csv'))

    def test_stale_page(self):
        self.html.write_bytes(page(asof='（2026年11月30日 午後6時00分 現在）'))
        with self.assertRaises(T.FetchError):
            self.run_()

    def test_before_update_hour(self):
        self.html.write_bytes(page(asof='（2026年12月1日 午前10時00分 現在）'))
        with self.assertRaises(T.FetchError) as cm:
            self.run_()
        self.assertIn('11時', str(cm.exception))

    def test_missing_currency(self):
        self.html.write_bytes(page(rows=[('米ドル', 1, 'USD', '147.37', '148.50')]))
        with self.assertRaises(T.FetchError) as cm:
            self.run_()
        self.assertIn('EUR', str(cm.exception))

    def test_bad_settings(self):
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps({**SETTINGS, 'markupExport': '1%'}), encoding='utf-8')
        with self.assertRaises(T.ConfigError):
            self.run_()
        (self.dir / '_exchange_rate' / 'settings.json').unlink()
        with self.assertRaises(T.ConfigError):
            self.run_()

    def test_main_exit_codes(self):
        self.html.write_bytes(page(asof='（2026年11月30日 午後6時00分 現在）'))
        argv = ['--shared-dir', str(self.dir), '--today', '2026-12-01', '--html', str(self.html)]
        self.assertEqual(T.main(argv), 1)
        self.assertEqual(T.main(['--settings', str(self.dir / 'none.json'), '--out', str(self.dir / 'o.json')]), 2)


FORWARD = {'ratesAsOf': '2026-12', 'rates': {'JPY': 0.5, 'USD': 3.5, 'EUR': 2.0, 'SGD': 1.5}}   # 架空の金利


class ForwardTest(unittest.TestCase):
    def test_swap_formula(self):
        # 仲値 150、円0.5%・ドル3.5%：1か月 150×(1+0.005/12)/(1+0.035/12)−150 ＝ −0.3740… → −0.37
        self.assertEqual(T.forward_swap('149.00', '151.00', 1, 0.5, 3.5, 1), Decimal('-0.37'))
        # 3か月 150×1.00125/1.00875−150 ＝ −1.1152… → −1.12
        self.assertEqual(T.forward_swap('149.00', '151.00', 1, 0.5, 3.5, 3), Decimal('-1.12'))
        # 外貨のほうが金利が低ければ、スワップはプラス
        self.assertGreater(T.forward_swap('149.00', '151.00', 1, 2.0, 1.0, 3), 0)
        # 100 単位の表示は 1 単位に直してから
        self.assertEqual(T.forward_swap('450.00', '466.00', 100, 0.5, 3.5, 3), Decimal('-0.03'))


class ForwardRunTest(RunTest):
    def setUp(self):
        super().setUp()
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps({**SETTINGS, 'forward': FORWARD}), encoding='utf-8')

    def test_writes_draft(self):
        code, _ = self.run_()
        self.assertEqual(code, 0)
        usd = self.draft()['rates'][0]
        self.assertEqual(usd['swapAsOf'], '2026-12')
        self.assertEqual(set(usd['swaps']), {'1', '2', '3'})
        self.assertTrue(all(v < 0 for v in usd['swaps'].values()))
        self.assertLess(usd['swaps']['3'], usd['swaps']['1'])   # 期間が長いほど差が大きい

    def test_missing_rate(self):
        bad = {**SETTINGS, 'forward': {'ratesAsOf': '2026-12', 'rates': {'JPY': 0.5, 'USD': 3.5}}}
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps(bad), encoding='utf-8')
        with self.assertRaises(T.ConfigError) as cm:
            self.run_()
        self.assertIn('EUR', str(cm.exception))

    def test_adjust(self):
        # 調整幅は外貨の金利に足す：ドル 3.5%＋0.5%＝4.0% で計算したのと同じになる
        s = {**SETTINGS, 'forward': {**FORWARD, 'adjust': {'USD': 0.5}}}
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps(s), encoding='utf-8')
        self.run_()
        usd = self.draft()['rates'][0]
        self.assertEqual(usd['swaps']['3'], float(T.forward_swap('147.37', '148.50', 1, 0.5, 4.0, 3)))
        bad = {**SETTINGS, 'forward': {**FORWARD, 'adjust': {'USD': '0.5'}}}
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps(bad), encoding='utf-8')
        with self.assertRaises(T.ConfigError):
            self.run_('--force')

    def test_bad_as_of(self):
        bad = {**SETTINGS, 'forward': {**FORWARD, 'ratesAsOf': '2026/12'}}
        (self.dir / '_exchange_rate' / 'settings.json').write_text(json.dumps(bad), encoding='utf-8')
        with self.assertRaises(T.ConfigError):
            self.run_()


class NoForwardTest(RunTest):
    def test_writes_draft(self):
        self.run_()
        self.assertNotIn('swaps', self.draft()['rates'][0])


if __name__ == '__main__':
    unittest.main()
