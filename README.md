# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/oktamind/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/oktamind/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Tri-Rotate: a cross-sectional 4-hour momentum rotation across the four tokenized stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars. It ranks the assets by trailing 240-bar return, holds the top 3 clearing +60 bps, rebalances every 30 bars to equal weight (equity/3, capped at 50%), exits in stages when an asset leaves the wanted set, banks half of each position once at +200 bps over cost, and every 15 bars trims a third of any held asset whose 60-bar return fell below −80 bps (or tops up a third of the weight room above +200 bps). Deterministic, stdlib-only, Node 22. Dev grade on the frozen 24h window: net PnL +$8.01, 30 trades, max drawdown 1.01%.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=rrts6br6&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
