# MacroMemes

Worldview tokens on Solana. Each token is backed by a fixed basket of [Phoenix](https://phoenix.trade) perp positions that expresses one macro view. Buy the token to hold the view; sell or redeem it to exit.

Worldviews come in rival pairs, one pair per macro axis. The two tokens in a pair hold exactly opposite baskets:

| Axis | Worldview | Thesis | Basket | Leverage |
|---|---|---|---|---|
| Debasement | BRRR | They'll keep printing | GOLD +80%, EURUSD +20% | 1x |
| Debasement | HAWK | The Fed defends the dollar | GOLD −80%, EURUSD −20% | 1x |
| Rates | HIGHER FOR LONGER | The Fed keeps rates high | TLT −50%, USDJPY +50% | 2x |
| Rates | PIVOT | The Fed cuts | TLT +50%, USDJPY −50% | 2x |
| Inflation | STICKY | Inflation won't go away | WTIOIL +25%, TLT −75% | 1x |
| Inflation | TRANSITORY | It's transitory | WTIOIL −25%, TLT +75% | 1x |

Pick a side: a token gains when the world moves toward its view more than the market already expects, and its rival loses. The rates pair runs at 2x so that all three pairs swing by similar amounts.

Built for the Solana [Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon. Work in progress.
