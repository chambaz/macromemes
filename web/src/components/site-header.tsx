import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConnectButton } from "@/components/wallet/connect-button"
import { PROGRAM_LIVE } from "@/lib/config"

export function SiteHeader() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <Link href="/" className="font-display text-base font-semibold tracking-tight sm:text-lg">
            MACROMEMES
          </Link>
          {!PROGRAM_LIVE && (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="outline" className="hidden font-mono tracking-wide uppercase sm:inline-flex" />}>
                Demo
              </TooltipTrigger>
              <TooltipContent className="max-w-64">
                The program is not on mainnet yet. Prices and funding are live from Phoenix; mint and redeem show a quote
                and send nothing.
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <div className="flex items-center gap-3 sm:gap-5">
          <Link href="/how-it-works" className="text-base whitespace-nowrap text-muted-foreground hover:text-foreground sm:text-sm">
            How it works
          </Link>
          <ConnectButton />
        </div>
      </div>
    </header>
  )
}
