import { REPO_URL } from "@/lib/config"

export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
        <p className="max-w-prose text-pretty">
          Not audited. A token tracks a view; it does not promise to win. Live data from Phoenix.
        </p>
        <a href={REPO_URL} target="_blank" rel="noreferrer" className="hover:text-foreground">
          Source on GitHub
        </a>
      </div>
    </footer>
  )
}
