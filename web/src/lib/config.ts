/**
 * The program is on mainnet (since 6 Dec 2026): the app sends real mints and redeems. Turn this
 * off to fall back to demo mode, where mint and redeem only show a quote.
 */
export const PROGRAM_LIVE = true

/** The site's public address: token metadata and images are served from it. */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://web-production-7c5a2f8c.up.railway.app"

/** How often the keeper runs: the cron of the Railway `keeper` service (every 15 minutes). */
export const KEEPER_INTERVAL_MINUTES = 15

export const REPO_URL = "https://github.com/chambaz/macromemes"

export const AUTHOR_URL = "https://x.com/chambaz"
