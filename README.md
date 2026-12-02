# MacroMemes

Hold any macro view, long or short, in one token. No perp account, no margin, no liquidations to manage.

Each MacroMemes token is an SPL token backed by a fixed basket of [Phoenix](https://phoenix.trade) perp positions, held by a Solana program at 2x. Minting opens your share of the positions on Phoenix's order book in the same transaction; redeeming closes it and returns USDC.

## Worldviews

Six rival pairs, one per macro axis. The two tokens in a pair hold exactly opposite baskets. Pick a side: a token gains when the world moves toward its view more than the market already expects, and its rival loses.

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
| Crypto | ALTSEASON | The rest of crypto catches up | Long Solana 35%, Ether 15%; short Bitcoin 50% |
| Crypto | BTC MAXI | There is only Bitcoin | Long Bitcoin 50%; short Solana 35%, Ether 15% |

The Debasement and Inflation baskets were tested against the market signal for their thesis (real yields and breakeven inflation); legs that failed, or that cost too much in funding, were dropped. Every pair was checked for overlap with the others, so each is a different bet. Gold alone is not an inflation hedge, and BTC failed every test.

**Funding sets the odds.** Perps charge funding, and the crowded side pays the other. So in each pair, the token that pays funding is the **favorite**: it backs the view the crowd already holds, and gains only if the world moves further than the crowd expects. Its rival is the **underdog**: it earns about the same rate, so it is paid to wait, and it wins outright if the crowd is wrong. When the crowd changes its mind, funding flips, and so do the odds. One part does not flip: Phoenix charges longs an interest term even when neither side is crowded (about 5.5% a year on stock and commodity perps, 11% on crypto, none on FX).

The app shows each token's funding as its average a week over the last 7 days. Over months it can be as large as the move you bet on, so the tokens suit views held for days or weeks: BRRR at 2x moves about 2.7% in a typical week, against about 0.26% a week in funding on 2 Dec 2026.

## Status

Built for the Solana [Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon. Work in progress: not audited, deposit caps apply.

Proven so far: a Solana program PDA can be a Phoenix trader (register, deposit, trade and withdraw through signed CPIs), and Phoenix's mainnet onboarding accepts it.
