"""Run with python -m unittest backend.tests.test_refresh_universe."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import requests
from backend import refresh_universe as universe


class Response:
    def __init__(self, content):
        self.content = content
    def raise_for_status(self):
        pass


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(patch.stopall)
        patch.object(universe, 'ROOT', self.root).start()
        patch.object(universe, 'now_utc', return_value='2026-12-29T01:00:00+00:00').start()
        for market in universe.SOURCES:
            name = market.lower()
            suffix = {'NSE': '.NS', 'BSE': '.BO'}.get(market, '')
            stocks = [f'{s}{suffix}' for s in ('ABC', 'BCD', 'CDE', 'DEF', 'EFG')]
            (self.root / f'{name}_stocks.json').write_text(json.dumps({f'{name}_stocks': stocks}))
        self.manifest = self.root / 'manifest.txt'

    def test_nse_scope_preserves_other_files_and_records_changes(self):
        def fake(market, source, previous, check_size):
            self.assertEqual(market, 'NSE')
            return (previous - {'ABC.NS'}) | {'NEW.NS'}, []
        with patch.object(universe, 'download_symbols', side_effect=fake):
            self.assertEqual(universe.run_refresh('NSE', self.manifest), 0)
        snapshot = json.loads((self.root / 'nse_latest.json').read_text())
        self.assertEqual(snapshot['refresh']['added'], ['NEW.NS'])
        self.assertEqual(snapshot['refresh']['removed'], ['ABC.NS'])
        self.assertEqual(snapshot['refresh']['refreshed_at'], '2026-12-29T01:00:00+00:00')
        self.assertEqual(json.loads((self.root / 'nse_status.json').read_text())['outcome'], 'success')
        self.assertEqual(self.manifest.read_text().splitlines(), [
            'backend/stock_lists/nse_latest.json', 'backend/stock_lists/nse_status.json'])
        self.assertFalse((self.root / 'bse_latest.json').exists())
        self.assertFalse((self.root / 'nasdaq_status.json').exists())

    def test_failed_nse_keeps_exact_previous_bytes_and_records_failure(self):
        old = self.root / 'nse_latest.json'
        old.write_bytes(b'{"stocks":["ABC.NS","BCD.NS"],"refresh":{"refreshed_at":"2026-11-20T01:30:28+00:00"}}')
        previous = old.read_bytes()
        with patch.object(universe, 'download_symbols', side_effect=requests.Timeout('secret example')):
            self.assertEqual(universe.run_refresh('NSE', self.manifest), 1)
        self.assertEqual(old.read_bytes(), previous)
        status = json.loads((self.root / 'nse_status.json').read_text())
        self.assertEqual(status, {'attempted_at': '2026-12-29T01:00:00+00:00',
                                  'outcome': 'failure', 'reason': 'source_unavailable'})
        self.assertEqual(self.manifest.read_text().splitlines(), ['backend/stock_lists/nse_status.json'])

    def test_partial_weekly_success_does_not_publish_failed_snapshot_or_touch_nse(self):
        attempts = []
        def fake(market, source, previous, check_size):
            attempts.append((market, source))
            if market == 'BSE':
                raise ValueError('rejected')
            return previous, []
        with patch.object(universe, 'download_symbols', side_effect=fake):
            self.assertEqual(universe.run_refresh('OTHERS', self.manifest), 1)
        self.assertEqual([m for m, _ in attempts], ['BSE', 'BSE', 'NASDAQ', 'NYSE'])
        self.assertEqual(attempts[1][1], universe.BSE_FALLBACK)
        self.assertFalse((self.root / 'bse_latest.json').exists())
        self.assertFalse((self.root / 'nse_status.json').exists())
        self.assertTrue((self.root / 'nasdaq_latest.json').exists())
        self.assertTrue((self.root / 'nyse_latest.json').exists())
        self.assertEqual(json.loads((self.root / 'bse_status.json').read_text())['reason'], 'directory_rejected')
        self.assertEqual(self.manifest.read_text().splitlines(), [
            'backend/stock_lists/bse_status.json', 'backend/stock_lists/nasdaq_latest.json',
            'backend/stock_lists/nasdaq_status.json', 'backend/stock_lists/nyse_latest.json',
            'backend/stock_lists/nyse_status.json'])

    def test_validated_bse_fallback_source_is_recorded(self):
        def fake(market, source, previous, check_size):
            if source == universe.SOURCES['BSE']:
                raise requests.Timeout()
            return previous, []
        with patch.object(universe, 'download_symbols', side_effect=fake):
            _, info = universe.refresh('BSE')
        self.assertEqual(info['source'], universe.BSE_FALLBACK)

    def test_size_and_overlap_guard_reject_wrong_list(self):
        previous = {'ABC.NS', 'BCD.NS', 'CDE.NS', 'DEF.NS', 'EFG.NS'}
        with patch.dict(universe.MINIMUM, {'NSE': 3}), patch.object(universe.requests, 'get') as fetch:
            fetch.return_value = Response(b'SYMBOL\nABC\nBCD\n')
            with self.assertRaisesRegex(ValueError, 'small directory'):
                universe.download_symbols('NSE', universe.SOURCES['NSE'], previous, True)
            fetch.return_value = Response(b'SYMBOL\nAAA\nBBB\nCCC\nDDD\nEEE\n')
            with self.assertRaisesRegex(ValueError, 'overlap'):
                universe.download_symbols('NSE', universe.SOURCES['NSE'], previous, True)
            fetch.return_value = Response(b'SYMBOL\nABC\nBCD\nCDE\nDEF\nNEW\n')
            result, _ = universe.download_symbols('NSE', universe.SOURCES['NSE'], previous, True)
        self.assertEqual(result, (previous - {'EFG.NS'}) | {'NEW.NS'})

    def test_upstox_fallback_excludes_debt_gold_and_unknown_groups(self):
        groups = [('GOOD', 'A'), ('SME', 'MT'), ('REIT', 'IF'), ('BOND', 'F'),
                  ('GOVT', 'G'), ('GOLD', 'E'), ('UNKNOWN', '???')]
        rows = [{'segment': 'BSE_EQ', 'exchange': 'BSE', 'instrument_type': group,
                 'trading_symbol': symbol} for symbol, group in groups]
        rows.append({'segment': 'NSE_EQ', 'exchange': 'NSE', 'instrument_type': 'A', 'trading_symbol': 'WRONG'})
        result, unmapped = universe.load_symbols('BSE', Response(json.dumps(rows).encode()), universe.BSE_FALLBACK)
        self.assertEqual(result, {'GOOD.BO', 'SME.BO', 'REIT.BO'})
        self.assertEqual(unmapped, [])

    def test_transient_request_retries_once_without_replacing_previous(self):
        previous = {'ABC.NS', 'BCD.NS', 'CDE.NS'}
        with patch.dict(universe.MINIMUM, {'NSE': 3}), patch.object(universe, 'sleep') as delay, \
                patch.object(universe.requests, 'get', side_effect=[requests.Timeout(), Response(b'SYMBOL\nABC\nBCD\nCDE\n')]) as fetch:
            result, _ = universe.download_symbols('NSE', universe.SOURCES['NSE'], previous, True)
        self.assertEqual(result, previous)
        self.assertEqual(fetch.call_count, 2)
        delay.assert_called_once_with(2)

    def test_scope_selection(self):
        self.assertEqual(universe.selected_markets('ALL'), ('NSE', 'BSE', 'NASDAQ', 'NYSE'))
        with self.assertRaises(ValueError):
            universe.selected_markets('TYPO')


if __name__ == '__main__':
    unittest.main()
