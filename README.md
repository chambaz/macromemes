# MacroMemes

**Perpetual prediction tokens.** Pick a side on a big macro question, like a prediction market, but nothing resolves: each token is a basket of Phoenix perps, so it tracks the view for as long as you hold it.

Hold any macro view, long or short, in one token. No perp account, no margin, no liquidations to manage.

Each MacroMemes token is an SPL token backed by a fixed basket of [Phoenix](https://phoenix.trade) perp positions, held by a Solana program at 2x. Minting opens your share of the positions on Phoenix's order book in the same transaction; redeeming closes it and returns USDC.

## Worldviews

Five rival pairs, one per macro axis. The two tokens in a pair hold exactly opposite baskets. Pick a side: a token gains when the world moves toward its view more than the market already expects, and its rival loses.

| Axis | Token | Thesis | Basket (2x) |
|---|---|---|---|
| Debasement | BRRR | They'll keep printing | Long gold 60%, short USD 40% (vs EUR, GBP, JPY) |
| Debasement | HAWK | The Fed defends the dollar | Short gold 60%, long USD 40% (vs EUR, GBP, JPY) |
| Inflation | STICKY | Inflation won't go away | Long oil 40%, gold 25%, silver 15%; short Nasdaq 100 20% |
| Inflation | TRANSITORY | It's transitory | Short oil 40%, gold 25%, silver 15%; long Nasdaq 100 20% |
| AI | BUBBLE | The AI build-out keeps going | Long NVIDIA 30%, TSMC 15%, Micron 15%, Anthropic 15%; short S&P 500 25% |
| AI | POP | The AI trade unwinds | Short NVIDIA 30%, TSMC 15%, Micron 15%, Anthropic 15%; long S&P 500 25% |
| Store of value | DIGITAL GOLD | Bitcoin is the new gold | Long Bitcoin 50%; short gold 35%, silver 15% |
| Store of value | BOOMER ROCK | Gold has been money for 5,000 years | Long gold 35%, silver 15%; short Bitcoin 50% |
| World order | USA | America stays on top | Long S&P 500 40%, long USD 30% (vs EUR, GBP, JPY); short Alibaba 30% |
| World order | SELL AMERICA | The world moves on from America | Short S&P 500 40%, short USD 30% (vs EUR, GBP, JPY); long Alibaba 30% |

The Debasement and Inflation baskets were tested against the market signal for their thesis (real yields and breakeven inflation); legs that failed, or that cost too much in funding, were dropped. Every pair was checked for overlap with the others, so each is a different bet. Gold alone is not an inflation hedge, and BTC failed every test.

**Funding sets the odds.** Perps charge funding, and the crowded side pays the other. So in each pair, the token that pays funding is the **favorite**: it backs the view the crowd already holds, and gains only if the world moves further than the crowd expects. Its rival is the **underdog**: it earns about the same rate, so it is paid to wait, and it wins outright if the crowd is wrong. When the crowd changes its mind, funding flips, and so do the odds. One part does not flip: Phoenix charges longs an interest term even when neither side is crowded ([Phoenix's funding rules](https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate): about 11% a year on Bitcoin, 5.5% on stocks and commodities, 1.4% on Anthropic, none on FX).

The app shows each token's funding as its average a week over the last 7 days. Over months it can be as large as the move you bet on, so the tokens suit views held for days or weeks: BRRR at 2x moves about 2.7% in a typical week, against about 0.26% a week in funding on 2 Dec 2026.

## Live on mainnet

- App: https://macromemes.chambaz.tech
- Program: [`7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE`](https://solscan.io/account/7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE)
- Shared address lookup table: [`Cm1tEmcBYyLcRyCifp6vcD9mHfE18E75HYzBGhP4i6cT`](https://solscan.io/account/Cm1tEmcBYyLcRyCifp6vcD9mHfE18E75HYzBGhP4i6cT)

Each token accepts up to $5,000 in deposits while the program is new.

## How it works

![Architecture: holders, the web app and the keeper call one MacroMemes program, which trades on Phoenix](docs/architecture.png)

Each worldview is a program PDA that is also a registered Phoenix trader. Holders never touch Phoenix: the program trades for them, by CPI, in the holder's own transaction.

- **Mint.** You pay USDC. The program opens your share of every leg and mints you tokens. Shares are priced on the value you add after your own fills and fees, so holders who are already in never pay for your trade. Orders are fill-or-kill: if any leg would fill more than 1% from Phoenix's mark, the whole transaction fails and you keep your USDC.
- **Redeem.** You burn tokens. The program closes your share of every leg and pays you USDC. The admin can pause mints, but nobody can pause redeems. If Phoenix queues the withdrawal, the redeem fails and burns nothing.
- **Rebalance.** Prices move the weights. A keeper simulates a rebalance for every worldview every 15 minutes, and sends one only when a leg or its isolated collateral has drifted more than 10% from target. The program records the time of each rebalance, and the app shows it.
- **Margin.** Phoenix trades commodities (gold, silver, oil) only on isolated accounts, so each commodity leg gets its own subaccount, funded with that leg's share. All other legs share one cross-margin account.

![Mint: you pay USDC, the program deposits it on Phoenix and opens your share of every leg, then mints your shares](docs/mint.png)

## Built during the hackathon

Everything in this repo was built from 1 to 8 December 2026 for the Solana [Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon.

- **Program** (`programs/macromemes`): Rust on [Pinocchio](https://github.com/anza-xyz/pinocchio). Instructions: `initialize`, `mint`, `redeem`, `rebalance`, `view_nav`, `update_config` and `create_metadata`. Up to six legs per worldview, and up to four isolated subaccounts.
- **Tests**: 70 tests on [LiteSVM](https://github.com/LiteSVM/litesvm) with Phoenix's mainnet binaries. They cover gains and losses on every leg type, partial and full exits, withdrawal fees, dust holders and paused mints.
- **Mainnet-fork test** (`web/scripts/fork.mts`): copies live Phoenix state from mainnet and runs a real mint, rebalance and redeem for any basket.
- **Ops** (`web/scripts/ops.mts`): initialize, verify, open and close worldviews; token metadata; the lookup table; mint, redeem, rebalance, the keeper, and NAV. Every command simulates first and sends only with `--send`.
- **Web app** (`web`): Next.js 16, Tailwind and shadcn. Pairs with 24-hour, 7-day and 30-day performance, weekly funding, TVL, the keeper's last run, and mint and redeem from any Solana wallet.

Open-source parts: Phoenix's [Rise SDK](https://github.com/Ellipsis-Labs/rise-public) (CPI builders and the LiteSVM fixture).

## Development

```sh
# Program: build, then run the tests against Phoenix's mainnet binaries
./scripts/test.sh

# Web app
cd web
pnpm install
pnpm dev                   # http://localhost:3000
pnpm test && pnpm lint

# Mainnet fork: mint, rebalance and redeem $50 of HAWK against live Phoenix state
pnpm fork HAWK 50

# Mainnet operations (simulate only; add --send to send)
pnpm ops plan
pnpm ops nav HAWK
```

`RPC_URL` sets the Solana RPC endpoint for the app, the ops scripts and the keeper.

## Limits

- **Not audited.** Deposits are capped at $5,000 per token, and the upgrade key is held by the team. It moves to a multisig before caps rise.
- **Redeems need Phoenix to fill.** If a market is closed or its book is too thin to fill within the slippage limit, try again later.
- **Funding** can be as large as the move you bet on over months. The tokens suit views held for days or weeks.
- **Rivals are not exact opposites over time.** Over a small move they are opposite, but over weeks the moves compound differently, like every leveraged token.
