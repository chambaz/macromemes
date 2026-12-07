import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { DEAD_SHARES, REBALANCE_BAND_BPS } from "@/lib/program/constants"

/** Reads `pub const NAME: type = value;` from a program source file. */
function rustConst(file: string, name: string): bigint {
  const source = readFileSync(join(__dirname, "../../../../programs/macromemes/src", file), "utf8")
  const match = source.match(new RegExp(`pub const ${name}: \\w+ = ([\\d_]+);`))
  if (!match) throw new Error(`${name} not found in ${file}`)
  return BigInt(match[1].replaceAll("_", ""))
}

describe("constants mirrored from the program", () => {
  it("match the Rust source", () => {
    expect(BigInt(REBALANCE_BAND_BPS)).toBe(rustConst("instructions/rebalance.rs", "REBALANCE_BAND_BPS"))
    expect(DEAD_SHARES).toBe(rustConst("state.rs", "DEAD_SHARES"))
  })
})
