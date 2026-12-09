"""
Screener Dispatcher — main entry point for GitHub Actions.
Routes based on payload (market, logic, timeframe, params).
Loads stock lists, executes appropriate screener, formats output.
"""

from html import escape
from collections import Counter
from contextlib import nullcontext
import json
import os
import sys
from pathlib import Path
from datetime import datetime, timezone, timedelta
from time import monotonic
from tempfile import TemporaryDirectory
import re
import argparse

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from screeners.breakout_screener import BreakoutScreener
from screeners.pullback_screener import PullbackScreener
from screeners.data_fetcher import fetch_history_batch, get_history_window
from screeners.scan_report import write_report
from screeners.scheduled_watchlists import scheduled_watchlists
from screeners.telegram_notifier import (
    build_breakout_telegram_message,
    build_pullback_telegram_message,
    build_scheduled_telegram_message,
    send_telegram_message,
)


def load_stock_list(market):
    """
    Load stock list from JSON file based on market.

    Returns:
        List of stock symbols with market suffix (e.g., ['SBIN.NS', 'INFY.NS'])
    """
    stock_file = BASE_DIR / 'stock_lists' / f"{market.lower()}_stocks.json"

    latest = stock_file.with_name(f'{market.lower()}_latest.json')
    if latest.is_file():
        stock_file = latest

    try:
        with stock_file.open(encoding='utf-8') as f:
            data = json.load(f)

        default_suffixes = {'NSE': '.NS', 'BSE': '.BO'}
        suffix = data.get('suffix', default_suffixes.get(market.upper(), ''))
        stocks = data.get('stocks') or data.get(f'{market.lower()}_stocks', [])
        symbols = list(dict.fromkeys(
            stock if not suffix or stock.endswith(suffix) else f"{stock}{suffix}"
            for stock in stocks
        ))
        return symbols, data.get('refresh', {'source': 'Bundled stock list', 'refreshed_at': None})

    except FileNotFoundError:
        print(f"❌ Stock list file not found: {stock_file}")
        return [], {}
    except Exception as e:
        print(f"❌ Error loading stock list: {e}")
        return [], {}


def get_config(logic, timeframe, params):
    """
    Build configuration dictionary from payload params.

    Note: timeframe is passed as a direct constructor argument to the screener
    classes and is not needed inside config. It was previously duplicated here
    which was harmless but confusing — removed for clarity.
    """
    config = {
        'min_turnover': params.get('min_turnover', 10_000_000),
        'timeframe': timeframe,
    }

    if logic == 'breakout':
        config.update({
            'tolerance_below_avwap': params.get('tolerance_below_avwap', 0.05),
            'ceiling': params.get('ceiling', 0.10),
            'sustain_periods': params.get('sustain_periods', 3),
            'max_failed_attempts': params.get('max_failed_attempts', 2),
        })
        if 'fresh_confirmed_bars' in params:
            fresh_bars = params['fresh_confirmed_bars']
            if type(fresh_bars) is not int or fresh_bars < 1:
                raise ValueError('Fresh confirmation window must be a positive whole number')
            config['fresh_confirmed_bars'] = fresh_bars
    else:  # pullback
        config.update({
            'proximity_low_pct': params.get('proximity_low_pct', 0.0),
            'proximity_high_pct': params.get('proximity_high_pct', 2.0),
            'max_brief_crosses': params.get('max_brief_crosses', 5),
            'min_periods_old': params.get('min_periods_old', 20),
        })

    if logic == 'pullback' and 'max_spell_candles' in params:
        cap = params['max_spell_candles']
        if type(cap) is not int or cap < 1:
            raise ValueError('Pullback spell duration cap must be a positive whole number')
        config['max_spell_candles'] = cap

    return config


def get_anchor_periods(logic, timeframe, params):
    """
    Get anchor periods from params, or fall back to sensible defaults.
    """
    if 'anchor_periods' in params and params['anchor_periods']:
        return params['anchor_periods']

    if timeframe == 'daily':
        return [180, 365, 550, 730, 900]
    elif timeframe == 'weekly':
        return [52, 104, 156, 208, 260]
    elif timeframe == 'monthly':
        return [12, 36, 60, 84, 120]

    return []



IST = timezone(timedelta(hours=5, minutes=30))
STRATEGIES = {'breakout': BreakoutScreener, 'pullback': PullbackScreener}
SCHEDULE_DEFAULTS = {
    'breakout': {'max_failed_attempts': 0, 'fresh_confirmed_bars': 3},
    'pullback': {'max_brief_crosses': 3, 'max_spell_candles': 3},
}

# Saved presets and matching dated overrides take precedence.
SCHEDULE_TIMEFRAME_DEFAULTS = {
    ('weekly', 'breakout'): {'sustain_periods': 2},
    ('weekly', 'pullback'): {'min_periods_old': 5},
}


def scheduled_params(timeframe, logic, date):
    file = BASE_DIR / 'schedule_presets.json'
    presets = json.loads(file.read_text(encoding='utf-8')) if file.is_file() else {}
    preset = presets.get(f'{timeframe}-{logic}', {})
    override = preset.get('override') or {}
    params = override.get('params') if override.get('date') == date else None
    return {
        **SCHEDULE_DEFAULTS[logic],
        **SCHEDULE_TIMEFRAME_DEFAULTS.get((timeframe, logic), {}),
        **(preset.get('defaults') or {}),
        **(params or {}),
    }


def prepare(logic, timeframe, params):
    if not isinstance(params, dict):
        raise ValueError('Scan settings must be an object')
    periods = get_anchor_periods(logic, timeframe, params)
    maximum = {'daily': 2500, 'weekly': 520, 'monthly': 240}[timeframe]
    if not isinstance(periods, list) or not 1 <= len(periods) <= 12 or any(
        type(period) is not int or not 1 <= period <= maximum for period in periods
    ):
        raise ValueError(f'Choose 1–12 whole-number anchor periods from 1 to {maximum}')
    periods = list(dict.fromkeys(periods))
    config = get_config(logic, timeframe, params)
    return config, periods


def scan(args):
    end = datetime.now()
    now_ist = datetime.now(IST)
    run_date = now_ist.date().isoformat()
    if args.logic == 'scheduled' and (args.market != 'NSE' or args.timeframe == 'monthly'):
        raise ValueError('Scheduled presets are available for daily and weekly NSE scans')
    strategies = list(STRATEGIES) if args.logic == 'scheduled' else [args.logic]
    setups = {
        logic: prepare(
            logic, args.timeframe,
            scheduled_params(args.timeframe, logic, run_date)
            if args.logic == 'scheduled' else json.loads(args.params),
        ) for logic in strategies
    }
    stocks, universe = load_stock_list(args.market)
    if not stocks:
        raise ValueError(f'No stocks loaded for {args.market}')

    required = sorted({period for _, periods in setups.values() for period in periods})
    started = monotonic()
    # The morning alerts use sessions before their IST run date. Keep the same
    # cutoff when previewing them later in the day or when the runner is delayed.
    scheduled_cutoff = now_ist.replace(hour=0, minute=0, second=0, microsecond=0)
    window = (
        get_history_window(args.timeframe, required, end=scheduled_cutoff, completed_sessions_only=True)
        if args.logic == 'scheduled' else None
    )
    histories, statuses = fetch_history_batch(stocks, args.timeframe, required, window=window)
    print(f'History download took {monotonic() - started:.1f}s · {len(histories)}/{len(stocks)} symbols')
    latest_candles = {symbol: data.index[-1].date().isoformat() for symbol, data in histories.items()}
    candle_dates = Counter(latest_candles.values())

    for logic, (config, periods) in setups.items():
        run_id = f'{args.job_id}-{logic}' if args.logic == 'scheduled' else args.job_id
        directory = BASE_DIR / 'results' / 'runs' / run_id
        if args.dry_run:
            directory = args.dry_run_directory / run_id
        directory.mkdir(parents=True, exist_ok=True)
        screener = STRATEGIES[logic](stocks, args.market, args.timeframe, periods, config)

        df = screener.run((histories, statuses))
        for symbol, diagnostic in screener.diagnostics.items():
            if symbol in latest_candles:
                diagnostic['latest_candle'] = latest_candles[symbol]
            status = statuses.get(symbol)
            if status and status.candle_issue:
                diagnostic['candle_issue'] = status.candle_issue
                diagnostic['candle_recovered'] = status.recovered
                if status.recovery_source:
                    diagnostic['candle_recovery_source'] = status.recovery_source
        watchlists = scheduled_watchlists(logic, screener, config) if args.logic == 'scheduled' else None
        filename = f'{args.market.lower()}_{logic}_{args.timeframe}_{end.strftime("%d%b%Y").lower()}.csv'
        df.to_csv(directory / filename, index=False)
        coverage = write_report(directory, screener, {**config, 'anchor_periods': periods}, universe,
                                filename, candle_dates, watchlists)
        print(f'{run_id} · {coverage}')
        if watchlists is not None and (args.dry_run or (args.telegram_token and args.telegram_chat_id)):
            message, caption = build_scheduled_telegram_message(
                watchlists, coverage, candle_dates, config, args.market, logic, run_id,
            )
            if args.dry_run:
                print(message)
            else:
                print('Telegram:', send_telegram_message(message, args.telegram_token, args.telegram_chat_id,
                                                         attachment_caption=caption, scan_id=run_id))
        elif not args.dry_run and args.telegram_token and args.telegram_chat_id:
            formatter = (
                build_breakout_telegram_message if logic == 'breakout'
                else build_pullback_telegram_message
            )
            message = formatter(df, periods, config, args.market)
            title, separator, details = message.partition('\n')
            message = f"{title}\nScan ID: <code>{escape(str(run_id))}</code>{separator}{details}"
            print('Telegram:', send_telegram_message(message, args.telegram_token, args.telegram_chat_id))


def main():
    parser = argparse.ArgumentParser(description='ARGUS Screener')
    parser.add_argument('--market', choices=['NSE', 'BSE', 'NASDAQ', 'NYSE'], default='NSE')
    parser.add_argument('--logic', choices=[*STRATEGIES, 'scheduled'], default='breakout')
    parser.add_argument('--timeframe', choices=['daily', 'weekly', 'monthly'], default='daily')
    parser.add_argument('--params', default='{}')
    parser.add_argument('--job-id', default=f'local-{int(datetime.now().timestamp())}')
    parser.add_argument('--telegram-token', default=os.getenv('TELEGRAM_BOT_TOKEN'))
    parser.add_argument('--telegram-chat-id', default=os.getenv('TELEGRAM_CHAT_ID'))
    parser.add_argument('--dry-run', action='store_true', help='Preview scheduled Telegram alerts without publishing')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z0-9-]{1,80}', args.job_id):
        parser.error('Invalid scan ID')
    if args.dry_run and args.logic != 'scheduled':
        parser.error('--dry-run requires --logic scheduled')
    with TemporaryDirectory(prefix='argus-dry-run-') if args.dry_run else nullcontext() as report_dir:
        args.dry_run_directory = Path(report_dir) if report_dir else None
        scan(args)


if __name__ == '__main__':
    main()
