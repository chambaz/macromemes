import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ImageResponse } from "next/og"
import { findWorldview } from "@/lib/worldviews"

const SIZE = 512
/** The site's theme (globals.css), in hex: --background, --side-a and --side-b. */
const BACKGROUND = "#0b0c0e"
const TONE = { a: "#ffb330", b: "#37d2f2" } as const

/** The share token's image in wallets: its ticker in the display font and its side's color. */
export async function GET(_request: Request, { params }: RouteContext<"/tokens/[symbol]/image.png">) {
  const worldview = findWorldview((await params).symbol)
  if (!worldview) return new Response("Unknown worldview", { status: 404 })
  const font = await readFile(join(process.cwd(), "src/assets/fonts/MonaSansExpanded-SemiBold.ttf"))
  // Wallets crop token images to a circle, whose inner square is about 70% of the image. The
  // expanded display font runs about 0.85em a character.
  const fontSize = Math.min(120, Math.floor((SIZE * 0.7) / (worldview.ticker.length * 0.85)))
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: BACKGROUND,
          color: TONE[worldview.tone],
          fontFamily: "Mona Sans",
          fontSize,
          letterSpacing: "-0.03em",
        }}
      >
        {worldview.ticker}
      </div>
    ),
    {
      width: SIZE,
      height: SIZE,
      fonts: [{ name: "Mona Sans", data: font, weight: 600, style: "normal" }],
      headers: { "cache-control": "public, max-age=86400" },
    },
  )
}
