import { SITE_URL } from "@/lib/config"
import { basketSummary } from "@/lib/labels"
import { findWorldview, LEVERAGE } from "@/lib/worldviews"

/** The share token's metadata JSON, which its Metaplex metadata points at. Wallets read the image from here. */
export async function GET(_request: Request, { params }: RouteContext<"/tokens/[symbol]/metadata.json">) {
  const worldview = findWorldview((await params).symbol)
  if (!worldview) return Response.json({ error: "Unknown worldview" }, { status: 404 })
  const slug = worldview.symbol.toLowerCase()
  return Response.json(
    {
      name: worldview.name,
      symbol: worldview.ticker,
      description: `${worldview.thesis} A MacroMemes worldview token: ${basketSummary(worldview.legs).join(", ")}, held as Phoenix perps at ${LEVERAGE}x by a Solana program. Mint and redeem for USDC at its net asset value.`,
      image: `${SITE_URL}/tokens/${slug}/image.png`,
      external_url: `${SITE_URL}/${slug}`,
    },
    { headers: { "cache-control": "public, max-age=3600" } },
  )
}
