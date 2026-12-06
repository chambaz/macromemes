import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ImageResponse } from "next/og"
import { findWorldview } from "@/lib/worldviews"

const SIZE = 512
/** The site's side colors (globals.css): --side-a and --side-b. */
const TONE = { a: "#ffb330", b: "#37d2f2" } as const
/** The coin art's face, as fractions of the image: its center sits slightly up and left. */
const FACE = { x: 0.494, y: 0.494, diameter: 0.73 }
/** Thick enough to stay a clean line when a wallet shrinks the image to about 28px. */
const RING = 18

/** The share token's image in wallets: its emoji on a dark coin, ringed in its side's color. */
export async function GET(_request: Request, { params }: RouteContext<"/tokens/[symbol]/image.png">) {
  const worldview = findWorldview((await params).symbol)
  if (!worldview) return new Response("Unknown worldview", { status: 404 })
  const coin = await readFile(join(process.cwd(), "src/assets/coin.png"))
  const face = SIZE * FACE.diameter
  return new ImageResponse(
    (
      <div style={{ width: SIZE, height: SIZE, display: "flex", position: "relative" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- rendered to a PNG, not a page */}
        <img
          src={`data:image/png;base64,${coin.toString("base64")}`}
          width={SIZE}
          height={SIZE}
          alt=""
          style={{ position: "absolute", left: 0, top: 0 }}
        />
        <div
          style={{
            position: "absolute",
            left: SIZE * FACE.x - face / 2,
            top: SIZE * FACE.y - face / 2,
            width: face,
            height: face,
            borderRadius: "50%",
            border: `${RING}px solid ${TONE[worldview.tone]}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 210,
          }}
        >
          {worldview.emoji}
        </div>
      </div>
    ),
    {
      width: SIZE,
      height: SIZE,
      // Twemoji, so the emoji (flags included) looks the same in every wallet and on every OS.
      emoji: "twemoji",
      headers: { "cache-control": "public, max-age=86400" },
    },
  )
}
