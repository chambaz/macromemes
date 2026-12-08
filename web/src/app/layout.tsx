import type { Metadata } from "next"
import { Geist, Geist_Mono, Mona_Sans } from "next/font/google"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { WalletProvider } from "@/components/wallet/wallet-provider"
import "./globals.css"

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] })
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] })
const monaSans = Mona_Sans({ variable: "--font-mona-sans", subsets: ["latin"], axes: ["wdth"] })

export const metadata: Metadata = {
  title: { default: "MacroMemes: pick a side", template: "%s · MacroMemes" },
  description: "Perpetual prediction tokens: pick a side on the big macro questions. Each token is a basket of Phoenix perps at 2x.",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${monaSans.variable} dark scheme-only-dark antialiased`}
    >
      <body className="flex min-h-dvh flex-col">
        <WalletProvider>
          <TooltipProvider>
            <div className="isolate flex flex-1 flex-col">
              <SiteHeader />
              <main className="flex-1">{children}</main>
              <SiteFooter />
            </div>
          </TooltipProvider>
          <Toaster />
        </WalletProvider>
      </body>
    </html>
  )
}
