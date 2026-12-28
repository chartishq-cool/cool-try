"""Refresh exchange ticker snapshots, keeping the previous snapshot on error."""
import argparse
import csv
from datetime import datetime, timezone
import gzip
import io
import json
from pathlib import Path
import re
from time import sleep

import requests


ROOT = Path(__file__).resolve().parent / 'stock_lists'
SOURCES = {
    'NSE': 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
    'BSE': 'https://api.bseindia.com/BseIndiaAPI/api/ListofScripData_new/w?Group=&Scripcode=&segment=Equity&status=Active&scripName=',
    'NASDAQ': 'https://www.nasdaqtrader.com/dynamic/symdir/nasdaqlisted.txt',
    'NYSE': 'https://www.nasdaqtrader.com/dynamic/symdir/otherlisted.txt',
}
BSE_FALLBACK = 'https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz'
# Upstox BSE_EQ includes non-equities (notably F corporate debt, G government
# securities and E electronic gold receipts). Match BSE equity group codes,
# including trade-to-trade, SME and listed REIT/InvIT groups. Unknown groups
# remain excluded until reviewed; the existing whole-list coverage guard stays on.
# https://upstox.com/developer/api-documentation/instruments/
# https://www.bseindia.com/markets/MarketInfo/DownloadAttach.aspx?attachedId=8a7fec3a-95bc-4bd2-82de-76e2a84e2915&id=20250429-51
BSE_EQUITY_GROUPS = frozenset({
    'A', 'B', 'B1', 'B2', 'X', 'XT', 'M', 'MT', 'MS', 'T', 'TS',
    'Z', 'ZP', 'P', 'IF', 'IT', 'R', 'Y', 'ZY',
})
MINIMUM = {'NSE': 1000, 'BSE': 2000, 'NASDAQ': 2000, 'NYSE': 1000}


def load_symbols(market, response, source):
    unmapped = set()
    if source == BSE_FALLBACK:
        payload = response.content
        if payload.startswith(b'\x1f\x8b'):
            payload = gzip.decompress(payload)
        symbols = [
            row['trading_symbol'] for row in json.loads(payload)
            if row.get('segment') == 'BSE_EQ' and row.get('exchange') == 'BSE'
            and row.get('instrument_type') in BSE_EQUITY_GROUPS
        ]
    elif market == 'BSE':
        rows = [{key.lower(): value for key, value in row.items()} for row in response.json()]
        symbols = [row['scrip_id'] for row in rows]
    else:
        text = response.content.decode('utf-8-sig')
        if market == 'NSE':
            rows = csv.DictReader(io.StringIO(text))
            symbols = [row['SYMBOL'] for row in rows]
        else:
            rows = csv.DictReader(io.StringIO(text), delimiter='|')
            symbols = [
                row['Symbol'] if market == 'NASDAQ' else row['ACT Symbol']
                for row in rows if row.get('Test Issue') == 'N'
                and (market == 'NASDAQ' or row['Exchange'] == 'N')
            ]

    normalized = set()
    suffix = {'NSE': '.NS', 'BSE': '.BO'}.get(market, '')
    for raw in symbols:
        value = str(raw or '').strip().upper()
        if market in ('NASDAQ', 'NYSE') and re.fullmatch(r'[A-Z]{1,5}\.[A-Z]', value):
            value = value.replace('.', '-')
        allowed = r'[A-Z0-9][A-Z0-9&_-]{0,29}' if suffix else r'[A-Z0-9]+(?:-[A-Z])?'
        if re.fullmatch(allowed, value):
            normalized.add(value + suffix)
        elif value:
            unmapped.add(value)
    return normalized, sorted(unmapped)


def download_symbols(market, source, previous, check_size):
    # One bounded retry for transient transport errors and HTTP throttling/5xx.
    for attempt in range(2):
        try:
            response = requests.get(source, headers={
                'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bseindia.com/',
            }, timeout=45)
            response.raise_for_status()
            break
        except requests.RequestException as error:
            code = error.response.status_code if error.response is not None else None
            retryable = isinstance(error, (requests.ConnectionError, requests.Timeout)) or code == 429 or (code is not None and code >= 500)
            if attempt or not retryable:
                raise
            sleep(2)
    symbols, unmapped = load_symbols(market, response, source)
    if len(symbols) < MINIMUM[market] or (check_size and len(symbols) < 0.8 * len(previous)):
        raise ValueError(f'Unexpectedly small directory ({len(symbols)} symbols)')
    # A directory with plausible size but wrong instruments must not replace a good list.
    if check_size and len(symbols & previous) < 0.8 * len(previous):
        raise ValueError(f'Directory overlap differs too much from the previous list ({len(symbols & previous)} matching)')
    if source == BSE_FALLBACK:
        overlap = len(symbols & previous)
        if overlap < 0.8 * len(previous) or len(symbols) > 1.2 * len(previous):
            raise ValueError(f'BSE fallback coverage differs too much from the previous list '
                             f'({overlap} matching, {len(symbols)} total, {len(previous)} previous)')
    return symbols, unmapped


def now_utc():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def atomic_json(target, data):
    temp = target.with_suffix('.tmp')
    temp.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8')
    temp.replace(target)


def refresh(market):
    target = ROOT / f'{market.lower()}_latest.json'
    baseline = ROOT / f'{market.lower()}_stocks.json'
    previous_data = json.loads((target if target.exists() else baseline).read_text(encoding='utf-8-sig'))
    previous = set(previous_data.get('stocks') or previous_data[f'{market.lower()}_stocks'])
    source = SOURCES[market]
    try:
        symbols, unmapped = download_symbols(market, source, previous, target.exists())
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError) as error:
        if market != 'BSE':
            raise
        print(f'::warning::BSE exchange feed unavailable. Trying Upstox. {error}')
        source = BSE_FALLBACK
        symbols, unmapped = download_symbols(market, source, previous, target.exists())
    refresh_info = {
        'source': source, 'refreshed_at': now_utc(),
        'added': sorted(symbols - previous), 'removed': sorted(previous - symbols), 'unmapped': unmapped,
    }
    print(f"{market}: {len(symbols)} symbols, +{len(refresh_info['added'])}, "
          f"-{len(refresh_info['removed'])}, {len(unmapped)} unmapped")
    atomic_json(target, {'stocks': sorted(symbols), 'refresh': refresh_info})
    return target, refresh_info


REFRESH_ERRORS = (
    requests.RequestException, ValueError, KeyError, TypeError, AttributeError, OSError, EOFError,
)


def selected_markets(scope):
    if scope == 'NSE':
        return ('NSE',)
    if scope == 'OTHERS':
        return ('BSE', 'NASDAQ', 'NYSE')
    if scope == 'ALL':
        return tuple(SOURCES)
    raise ValueError('Unknown refresh scope')


def run_refresh(scope='ALL', manifest=None):
    """Attempt each requested market independently; publish only explicitly generated files."""
    failed = False
    generated = []
    for market in selected_markets(scope):
        status_file = ROOT / f'{market.lower()}_status.json'
        try:
            target, info = refresh(market)
            generated.append(target)
            status = {'attempted_at': info['refreshed_at'], 'outcome': 'success'}
        except REFRESH_ERRORS as error:
            print(f'::warning::{market} refresh failed. Using the previous list. {error}')
            failed = True
            # No exception payload or credentials are published in the public metadata.
            reason = ('source_unavailable' if isinstance(error, requests.RequestException)
                      else 'directory_rejected' if isinstance(error, (ValueError, KeyError, TypeError, AttributeError))
                      else 'refresh_error')
            status = {'attempted_at': now_utc(), 'outcome': 'failure', 'reason': reason}
        try:
            atomic_json(status_file, status)
            generated.append(status_file)
        except OSError as error:
            print(f'::warning::{market} status could not be saved. {error}')
            failed = True
    if manifest is not None:
        # Relative paths are restricted to files written above, never unrelated snapshots.
        manifest.write_text(''.join(f'backend/stock_lists/{file.name}\n' for file in generated), encoding='utf-8')
    return int(failed)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scope', choices=('ALL', 'NSE', 'OTHERS'), default='ALL')
    parser.add_argument('--manifest', type=Path)
    args = parser.parse_args()
    raise SystemExit(run_refresh(args.scope, args.manifest))
