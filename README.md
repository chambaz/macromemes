# MacroMemes

Hold any macro view, long or short, in one token. No perp account, no margin, no liquidations to manage.

Each MacroMemes token is an SPL token backed by a fixed basket of [Phoenix](https://phoenix.trade) perp positions, held by a Solana program at 2x. Minting opens your share of the positions on Phoenix's order book in the same transaction; redeeming closes it and returns USDC.

## Worldviews

Three rival pairs, one per macro axis. The two tokens in a pair hold exactly opposite baskets. Pick a side: a token gains when the world moves toward its view more than the market already expects, and its rival loses.

| Axis | Token | Thesis | Basket (2x) |
|---|---|---|---|
| Debasement | BRRR | They'll keep printing | Long gold 80%, short USD (via EUR/USD) 20% |
| Debasement | HAWK | The Fed defends the dollar | Short gold 80%, long USD (via EUR/USD) 20% |
| Rates | HIGHER FOR LONGER | The Fed keeps rates high | Short TLT 60%, long USD (via EUR/USD) 40% |
| Rates | PIVOT | The Fed cuts | Long TLT 60%, short USD (via EUR/USD) 40% |
| Inflation | STICKY | Inflation won't go away | Long oil 25%, short TLT 75% |
| Inflation | TRANSITORY | It's transitory | Short oil 25%, long TLT 75% |

Each leg was tested against the market signal for its thesis (real yields, the 2-year yield, breakeven inflation), and legs that failed were dropped. Gold is not an inflation hedge, and BTC failed every test.

**Funding.** Perps charge funding, and it can be as large as the move you are betting on. In each pair one side pays funding and the other collects it. The app shows each token's funding as an annual rate.

## Status

Built for the Solana [Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon. Work in progress: not audited, deposit caps apply.

Proven so far: a Solana program PDA can be a Phoenix trader (register, deposit, trade and withdraw through signed CPIs), and Phoenix's mainnet onboarding accepts it.
