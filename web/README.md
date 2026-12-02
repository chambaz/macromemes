# MacroMemes web app

Next.js app for minting and redeeming worldview tokens. Prices, funding and fees come live from the Phoenix public API; backtests come from `src/data/backtests.json` (made by `../scripts/backtest.py`).

```bash
pnpm install
pnpm dev     # http://localhost:3000
pnpm test    # basket math
pnpm build
```

Until the program is on mainnet the app runs in demo mode (`src/lib/config.ts`): mint and redeem show a quote and send nothing.
