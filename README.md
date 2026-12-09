# Screener-cloud
Cloud-based NSE screener with Vercel + GitHub Actions

## Running ARGUS

Set a strong, randomly generated `ARGUS_ACCESS_KEY` in the frontend deployment environment alongside the existing `GITHUB_TOKEN` and repository setting, then redeploy. Enter the key in the dashboard to run scans, edit scheduled presets, and view scan reports. Keep the key in the server environment. The GitHub token needs contents read/write and Actions read for this repository. Saving presets writes to `main`, so the deployment token must be allowed to update the preset file.

### Scan rules and scheduled settings

- Both strategies count the latest N candles at the selected timeframe. Breakout anchors at the highest high in that window, and pullback anchors at the lowest eligible low after applying the minimum anchor age. Breakout tolerance and ceiling are entered as percentages in the dashboard and converted to the existing decimal representation.
- Daily scans request extra calendar history to obtain enough trading candles. Each strategy skips a lookback when the stock has fewer candles than requested and reports insufficient history.
- The two weekday NSE jobs start at 5:00 a.m. IST (daily) and 5:15 a.m. IST (weekly). Each downloads history once and evaluates both strategies, with separate CSVs and Telegram messages. Pullbacks move earlier from their previous 5:45 and 6:00 starts. GitHub may queue a job after its scheduled time.
- In the dashboard, choose NSE and daily or weekly, then open **Scheduled NSE settings**. Load the default or the dated override into the form, edit the fields, and save as the recurring default or for a particular weekday (IST). A dated override applies only on that date. Saving after that morning’s scan has started won’t rerun it.
- Each scheduled scan sends one Telegram alert with the scan ID, latest candle date, coverage and ranked TradingView lists. Scheduled breakout defaults to three daily closes or two weekly closes above AVWAP; saved presets can override this. Fresh is based on the actual crossover in the latest three candles, not its confirmation date. It must sustain the required consecutive closes above moving AVWAP and never close below the moving AVWAP afterward. The 5% cushion does not apply to Fresh. Older qualified holds are listed separately as Established. Both groups preserve Pure, Retry 1, and Retry 2 tiers. Pending first breaks are separate. Scheduled pullback excludes the latest 20 daily candles or 5 weekly candles from anchor selection by default. Pullback alerts show the strict band and stocks up to one percentage point above it, both within the configured spell limit. Each ticker appears once per alert in its strongest group. If the list exceeds Telegram's text limit, the alert includes all tickers in a text attachment.
- For scheduled daily NSE scans, missing or incomplete latest Yahoo candles can be filled from the official NSE cash bhavcopy. The scanner checks the preceding session, instrument identity and price basis before using an exchange candle. Yahoo retry still handles other incomplete downloads. Scan diagnostics report the recovery source and any remaining gaps.
- To preview the two alerts for one timeframe, use **Actions → Screener → Run workflow** and select daily or weekly. The dry run prints previews in the job log and leaves Telegram and saved scan reports untouched. Scheduled scans and previews request sessions before the run date in India, so a daytime preview uses the same date cutoff as the morning scan.

### Stock lists and scan reports

The **Refresh stock lists** workflow runs at 1:30 a.m. IST on weekdays and can also be started in Actions. It uses NSE's equity segment, BSE's active equity directory and Nasdaq Trader's NASDAQ/NYSE directories. The NSE SME and ETF lists are separate and currently excluded. The US directories retain supported listed instrument types, including ETFs. The workflow records additions, removals and unsupported symbol formats. A failed refresh keeps that market's previous snapshot or the bundled list if no snapshot has succeeded.

Manual and scheduled reports are saved under `backend/results/runs/<scan ID>/`. The original dated CSV location is also maintained. The CSV and dashboard continue to use the configured rules. Scheduled reports also save the Telegram tiers in `summary.json`. The dashboard shows coverage and lets you look up a ticker against any new scan ID. A pass in multiple periods stays visible in diagnostics even when identical anchors collapse to a single CSV row.

Scan reports, settings and ticker snapshots inherit the repository’s visibility. GitHub API access keys and bot credentials are environment secrets. Per-scan reports increase repository storage over time.
