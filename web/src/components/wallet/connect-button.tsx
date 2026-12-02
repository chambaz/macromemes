"use client"

import { useConnect, useDisconnect, type UiWallet } from "@wallet-standard/react"
import { ChevronDownIcon, LogOutIcon, WalletIcon } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useWallet } from "@/components/wallet/wallet-provider"
import { shortAddress } from "@/lib/format"

export function ConnectButton() {
  const { wallets, wallet, account } = useWallet()

  if (wallet && account) return <ConnectedMenu wallet={wallet} address={account.address} />

  if (wallets.length === 0) {
    return (
      <Button variant="outline" nativeButton={false} render={<a href="https://phantom.com/download" target="_blank" rel="noreferrer" />}>
        Get Phantom
      </Button>
    )
  }

  if (wallets.length === 1) return <ConnectOne wallet={wallets[0]} />

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        Connect wallet
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {wallets.map((candidate) => (
          <ConnectItem key={candidate.name} wallet={candidate} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function WalletLogo({ wallet }: { wallet: UiWallet }) {
  // Wallet icons are data URIs from the wallet extension, so next/image adds nothing here.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={wallet.icon} alt="" className="size-5 rounded" />
}

/** With one wallet installed there is nothing to choose, so the button connects it directly. */
function ConnectOne({ wallet }: { wallet: UiWallet }) {
  const { select } = useWallet()
  const [isConnecting, connect] = useConnect(wallet)

  return (
    <Button
      variant="outline"
      disabled={isConnecting}
      onClick={() => {
        connect()
          .then(() => select(wallet))
          .catch(() => {
            // The user closed or refused the wallet's prompt; the button stays ready to try again.
          })
      }}
    >
      {isConnecting ? "Connecting…" : "Connect wallet"}
    </Button>
  )
}

function ConnectItem({ wallet }: { wallet: UiWallet }) {
  const { select } = useWallet()
  const [isConnecting, connect] = useConnect(wallet)
  const [error, setError] = useState<string>()

  return (
    <DropdownMenuItem
      disabled={isConnecting}
      closeOnClick={false}
      onClick={() => {
        setError(undefined)
        connect()
          .then(() => select(wallet))
          .catch((cause: Error) => setError(cause.message || "The wallet refused to connect."))
      }}
    >
      <WalletLogo wallet={wallet} />
      <div className="min-w-0 flex-1">
        <div className="truncate">{isConnecting ? "Connecting…" : wallet.name}</div>
        {error && <div className="truncate text-xs text-destructive">{error}</div>}
      </div>
    </DropdownMenuItem>
  )
}

function ConnectedMenu({ wallet, address }: { wallet: UiWallet; address: string }) {
  const { select } = useWallet()
  const [, disconnect] = useDisconnect(wallet)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <WalletLogo wallet={wallet} />
        <span className="font-mono">{shortAddress(address)}</span>
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-1.5">
            <WalletIcon className="size-3.5" />
            {wallet.name}
          </DropdownMenuLabel>
          <DropdownMenuItem
            onClick={() => {
              select(undefined)
              disconnect().catch(() => {
                // The wallet keeps its own authorization; forgetting it here is enough.
              })
            }}
          >
            <LogOutIcon />
            Disconnect
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
