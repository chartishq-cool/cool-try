import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta
from unittest.mock import patch

import pandas as pd
from pandas.testing import assert_frame_equal

from screeners.data_fetcher import (
    FETCH_INCOMPLETE_CANDLE, FETCH_OK, _clean_history,
    fetch_history_batch, get_history_window,
)
from screeners.nse_daily import NseCandle, NseWeeklySessions, load_nse_weekly_sessions


WEEK = date(2026, 12, 28)
PRIOR = date(2026, 12, 24)
SYMBOL = 'ABC.NS'


def candle(previous, opening, high, low, close, volume, isin='TEST'):
    return NseCandle(isin, previous, {
        'Open': opening, 'High': high, 'Low': low, 'Close': close, 'Volume': volume,
    })


MONDAY = candle(100, 101, 106, 99, 105, 45_000)
TUESDAY = candle(105, 107, 113, 103, 111, 63_000)
PREVIOUS = candle(97, 98, 103, 96, 100, 40_000)


def backup(*days, missing=()):
    return NseWeeklySessions(WEEK, tuple(
        (day, {SYMBOL: value}) for day, value in days
    ), PRIOR, {SYMBOL: PREVIOUS}, missing)


def weekly_raw(aggregate=None, tz=None):
    # Earlier weeks include genuine adjustment factors; never rewrite them.
    frame = pd.DataFrame({
        'Open': 99., 'High': 102., 'Low': 98., 'Close': 100.,
        'Adj Close': 91., 'Volume': 200_000.,
    }, index=pd.date_range(end='2026-12-21', periods=12, freq='W-MON', tz=tz))
    frame.iloc[-1, frame.columns.get_loc('Adj Close')] = 100.
    if aggregate:
        frame.loc[pd.Timestamp(WEEK, tz=tz)] = {**aggregate, 'Adj Close': aggregate['Close']}
    return frame


def check(raw, source, cutoff=date(2026, 12, 29), retries=None, scheduled=True):
    window = get_history_window('weekly', [52, 260], end=datetime.combine(cutoff, datetime.min.time()),
                                completed_sessions_only=scheduled)
    with patch('screeners.data_fetcher._download_symbols',
               side_effect=retries if retries is not None else None,
               return_value=raw) as download, patch(
                'screeners.data_fetcher.load_nse_weekly_sessions', return_value=source) as load, patch(
                'screeners.data_fetcher.time.sleep'):
        histories, statuses = fetch_history_batch([SYMBOL], 'weekly', [52, 260], window=window)
    return histories.get(SYMBOL), statuses[SYMBOL], download.call_count, load.call_count


class WeeklyRecovery(unittest.TestCase):
    def test_dec29_reproduces_both_missing_close_fields(self):
        source = backup((WEEK, MONDAY))
        healthy = weekly_raw(MONDAY.prices)
        bad = healthy.copy()
        bad.loc[pd.Timestamp(WEEK), ['Close', 'Adj Close']] = float('nan')
        repaired, status, calls, loads = check(bad, source)
        expected, _ = _clean_history(healthy)
        assert_frame_equal(repaired, expected, check_freq=False)
        self.assertEqual((calls, loads), (1, 1))
        self.assertEqual(status.recovery_source, 'nse')
        self.assertTrue(status.recovered)
        self.assertEqual(status.candle_issue['nse_completed_through'], '2026-12-28')
        self.assertEqual(status.candle_issue['invalid_fields'], ['Close', 'Adj Close'])

    def test_multi_session_aggregation_missing_or_absent_week(self):
        source = backup((WEEK, MONDAY), (WEEK + timedelta(days=1), TUESDAY))
        aggregate = {'Open': 101, 'High': 113, 'Low': 99, 'Close': 111, 'Volume': 108_000}
        healthy = weekly_raw(aggregate, tz='Asia/Kolkata')
        bad = healthy.copy()
        bad.iloc[-1, bad.columns.get_loc('Close')] = float('nan')
        expected, _ = _clean_history(healthy)
        for raw in (bad, healthy.iloc[:-1], healthy.assign(Volume=lambda f: f.Volume.mask(f.index == f.index[-1], 0))):
            with self.subTest(rows=len(raw)):
                repaired, status, calls, _ = check(raw, source, date(2026, 12, 30))
                assert_frame_equal(repaired, expected, check_freq=False)
                self.assertEqual(status.candle_issue['nse_weekly_sessions'], 2)
                self.assertEqual(calls, 1)

    def test_healthy_week_and_manual_mode_unchanged(self):
        raw = weekly_raw(MONDAY.prices)
        source = backup((WEEK, MONDAY))
        for scheduled in (True, False):
            result, status, calls, loads = check(raw, source, scheduled=scheduled)
            assert_frame_equal(result, _clean_history(raw)[0])
            self.assertFalse(status.recovered)
            self.assertEqual((calls, loads), (1, int(scheduled)))

    def test_monday_cutoff_excludes_live_same_day_bar(self):
        raw = weekly_raw(MONDAY.prices)
        result, status, _, _ = check(raw, None, WEEK)
        assert_frame_equal(result, _clean_history(raw.iloc[:-1])[0])
        self.assertEqual(status.status, FETCH_OK)

    def test_no_fabrication_on_changed_identity_basis_or_missing_sessions(self):
        raw = weekly_raw(MONDAY.prices)
        raw.loc[pd.Timestamp(WEEK), ['Close', 'Adj Close']] = float('nan')
        correct = backup((WEEK, MONDAY))
        wrong_basis = raw.copy()
        wrong_basis.iloc[-2, wrong_basis.columns.get_loc('Adj Close')] = 95
        older_invalid = raw.copy()
        older_invalid.iloc[-3, older_invalid.columns.get_loc('Close')] = float('nan')
        duplicate = pd.concat([raw, raw.iloc[-1:]])
        for frame, source, cutoff in [
            (raw, replace(correct, previous={}), date(2026, 12, 29)),
            (raw, backup((WEEK, replace(MONDAY, isin='OTHER'))), date(2026, 12, 29)),
            (raw, backup((WEEK, replace(MONDAY, previous_close=90))), date(2026, 12, 29)),
            (wrong_basis, correct, date(2026, 12, 29)),
            (older_invalid, correct, date(2026, 12, 29)),
            (duplicate, correct, date(2026, 12, 29)),
            (raw, replace(correct, sessions=((WEEK, {}), (WEEK + timedelta(days=1), {SYMBOL: TUESDAY}))), date(2026, 12, 30)),
            (raw, backup((WEEK, MONDAY), (WEEK + timedelta(days=1), TUESDAY)), date(2026, 12, 29)),
            (raw, None, date(2026, 12, 29)),
        ]:
            with self.subTest(source=source, rows=len(frame)):
                result, status, _, _ = check(frame, source, cutoff)
                self.assertIsNone(result)
                self.assertEqual(status.status, FETCH_INCOMPLETE_CANDLE)

    def test_ambiguous_missing_weekday_requires_matching_range_and_volume(self):
        source = backup((WEEK, MONDAY), missing=(WEEK + timedelta(days=1),))
        raw = weekly_raw(MONDAY.prices)
        raw.loc[pd.Timestamp(WEEK), ['Close', 'Adj Close']] = float('nan')
        good, status, _, _ = check(raw, source, date(2026, 12, 30))
        self.assertTrue(status.recovered)
        self.assertEqual(good.iloc[-1]['Volume'], 45_000)
        raw.loc[pd.Timestamp(WEEK), 'Volume'] = 45_001
        bad, status, _, _ = check(raw, source, date(2026, 12, 30))
        self.assertIsNone(bad)
        self.assertEqual(status.status, FETCH_INCOMPLETE_CANDLE)

    def test_retry_still_recovers_yahoo_and_rejects_old_only(self):
        healthy = weekly_raw(MONDAY.prices)
        bad = healthy.copy()
        bad.loc[pd.Timestamp(WEEK), ['Close', 'Adj Close']] = float('nan')
        for retry, recovered in [(healthy, True), (healthy.iloc[:-1], False)]:
            result, status, calls, _ = check(bad, None, retries=[bad, retry])
            self.assertEqual(calls, 2)
            self.assertEqual(status.recovered, recovered)
            self.assertEqual(result is not None, recovered)

    def test_loader_holiday_week_and_no_future_sessions(self):
        data = {WEEK: {SYMBOL: MONDAY}, PRIOR: {SYMBOL: PREVIOUS}}
        with patch('screeners.nse_daily._download_session', side_effect=lambda day: data.get(day, {})) as download:
            result = load_nse_weekly_sessions(date(2026, 12, 29))
        self.assertEqual(result.week_start, WEEK)
        self.assertEqual(result.previous_date, PRIOR)
        self.assertEqual(result.sessions, ((WEEK, {SYMBOL: MONDAY}),))
        self.assertEqual(result.missing_weekdays, ())
        self.assertEqual([c.args[0] for c in download.call_args_list],
                         [date(2026, 12, x) for x in (28, 27, 26, 25, 24)])
        with patch('screeners.nse_daily._download_session', return_value=None):
            self.assertIsNone(load_nse_weekly_sessions(date(2026, 12, 29)))

    def test_loader_friday_or_monday_scan_uses_correct_week(self):
        friday = date(2026, 12, 18)
        data = {date(2026, 12, 21) + timedelta(days=x): {SYMBOL: MONDAY}
                for x in range(4)}
        data[friday] = {SYMBOL: PREVIOUS}
        for cutoff in (date(2026, 12, 25), WEEK):
            with patch('screeners.nse_daily._download_session', side_effect=lambda day: data.get(day, {})):
                result = load_nse_weekly_sessions(cutoff)
            self.assertEqual(result.week_start, date(2026, 12, 21))
            self.assertEqual(len(result.sessions), 4)
            self.assertEqual(result.previous_date, friday)
            self.assertEqual(result.missing_weekdays, () if cutoff.day == 25 else (date(2026, 12, 25),))
