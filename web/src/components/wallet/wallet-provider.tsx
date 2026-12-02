"use client"

import { SolanaSignAndSendTransaction } from "@solana/wallet-standard-features"
import { StandardConnect, type StandardConnectFeature } from "@wallet-standard/core"
import { getWalletFeature, useWallets, type UiWallet, type UiWalletAccount } from "@wallet-standard/react"
import { createContext, use, useEffect, useMemo, useState } from "react"

const CHAIN = "solana:mainnet"
const STORAGE_KEY = "macromemes:wallet"

type WalletState = {
  /** Wallets that can sign and send Solana mainnet transactions. */
  wallets: readonly UiWallet[]
  wallet: UiWallet | undefined
  account: UiWalletAccount | undefined
  /** Remembers a wallet the user connected, so the next visit reconnects it. */
  select: (wallet: UiWallet | undefined) => void
}

const WalletContext = createContext<WalletState | undefined>(undefined)

function supportsSolana(wallet: UiWallet) {
  return wallet.chains.includes(CHAIN) && wallet.features.includes(SolanaSignAndSendTransaction)
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const all = useWallets()
  const wallets = useMemo(() => all.filter(supportsSolana), [all])
  const [name, setName] = useState<string>()

  // Reconnect, without a prompt, the wallet the user connected last time.
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY)
    const wallet = wallets.find((candidate) => candidate.name === saved)
    if (!wallet || name === saved) return
    const { connect } = getWalletFeature(wallet, StandardConnect) as StandardConnectFeature[typeof StandardConnect]
    connect({ silent: true })
      .then(() => setName(wallet.name))
      .catch(() => localStorage.removeItem(STORAGE_KEY))
  }, [wallets, name])

  const value = useMemo<WalletState>(() => {
    const wallet = wallets.find((candidate) => candidate.name === name)
    return {
      wallets,
      wallet,
      account: wallet?.accounts[0],
      select(next) {
        if (next) localStorage.setItem(STORAGE_KEY, next.name)
        else localStorage.removeItem(STORAGE_KEY)
        setName(next?.name)
      },
    }
  }, [wallets, name])

  return <WalletContext value={value}>{children}</WalletContext>
}

export function useWallet() {
  const context = use(WalletContext)
  if (!context) throw new Error("useWallet must be used inside WalletProvider")
  return context
}
