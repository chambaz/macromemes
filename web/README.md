# MacroMemes web app

Next.js app for minting and redeeming worldview tokens. Marks, fees and funding come from the Phoenix public API. Price history comes from the reference prices the perps track (Yahoo Finance daily closes), fetched on the server and cached for an hour.

```bash
pnpm install
pnpm dev     # http://localhost:3000
pnpm test    # basket math
pnpm build
```

Until the program is on mainnet the app runs in demo mode (`src/lib/config.ts`): mint and redeem show a quote and send nothing.
