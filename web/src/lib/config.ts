/**
 * The program is not on mainnet yet, so the app runs in demo mode: prices and funding are live,
 * but mint and redeem only show a quote. Sending transactions comes with the mainnet launch.
 */
export const PROGRAM_LIVE = false

/** The site's public address: token metadata and images are served from it. */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://web-production-7c5a2f8c.up.railway.app"

export const REPO_URL = "https://github.com/chambaz/macromemes"

export const AUTHOR_URL = "https://x.com/chambaz"
