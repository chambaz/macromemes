import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ConnectButton } from "@/components/wallet/connect-button"
import { PROGRAM_LIVE } from "@/lib/config"

export function SiteHeader() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <Link href="/" className="font-display text-lg font-semibold tracking-tight">
            MACROMEMES
          </Link>
          {!PROGRAM_LIVE && (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="outline" className="font-mono tracking-wide uppercase" />}>
                Demo
              </TooltipTrigger>
              <TooltipContent className="max-w-64">
                The program is not on mainnet yet. Prices and funding are live from Phoenix; mint and redeem show a quote
                and send nothing.
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <ConnectButton />
      </div>
    </header>
  )
}
