"use client"

import { address } from "@solana/kit"
import useSWR from "swr"
import { associatedTokenAddress, shareMintAddress, worldviewAddress } from "@/lib/program/addresses"
import { browserRpc } from "@/lib/program/browser-rpc"
import { ATOMS_PER_USDC, USDC_MINT } from "@/lib/program/constants"

const REFRESH_MS = 15_000
const LAMPORTS_PER_SOL = 1_000_000_000

/** What a wallet holds for trading a worldview: its shares, USDC and SOL, in whole units. */
export type Holdings = { shares: number; usdc: number; sol: number }

export function useHoldings(symbol: string, owner: string | undefined) {
  return useSWR(
    owner ? ["holdings", symbol, owner] : null,
    async (): Promise<Holdings> => {
      const rpc = browserRpc()
      const wallet = address(owner!)
      const shareMint = await shareMintAddress(await worldviewAddress(symbol))
      const [sharesAccount, usdcAccount] = await Promise.all([
        associatedTokenAddress(wallet, shareMint),
        associatedTokenAddress(wallet, USDC_MINT),
      ])
      const { value } = await rpc.getMultipleAccounts([sharesAccount, usdcAccount], { encoding: "jsonParsed" }).send()
      const amount = (account: (typeof value)[number]) => {
        const data = account?.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } } | undefined
        return Number(data?.parsed?.info?.tokenAmount?.amount ?? 0) / ATOMS_PER_USDC
      }
      const { value: lamports } = await rpc.getBalance(wallet).send()
      return { shares: amount(value[0]), usdc: amount(value[1]), sol: Number(lamports) / LAMPORTS_PER_SOL }
    },
    { refreshInterval: REFRESH_MS },
  )
}
