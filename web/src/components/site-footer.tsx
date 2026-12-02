import { GitHubIcon } from "@/components/github-icon"
import { Button } from "@/components/ui/button"
import { AUTHOR_URL, REPO_URL } from "@/lib/config"

export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-6 sm:px-6">
        <p className="text-base text-muted-foreground sm:text-sm">
          Built by{" "}
          <a href={AUTHOR_URL} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
            @chambaz
          </a>
        </p>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          nativeButton={false}
          render={<a href={REPO_URL} target="_blank" rel="noreferrer" aria-label="View on GitHub" />}
        >
          <GitHubIcon className="size-5" />
          <span aria-hidden="true" className="absolute top-1/2 left-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden" />
        </Button>
      </div>
    </footer>
  )
}
