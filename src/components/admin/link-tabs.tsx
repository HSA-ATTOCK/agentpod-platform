import Link from "next/link";
import { cn } from "@/lib/utils";

/** Filter pills that are plain links (?days=7, ?show=open…), for server-rendered admin pages. */
export function LinkTabs({ label, options, value }: { label: string; options: { href: string; label: string; value: string }[]; value: string }) {
  return (
    <nav aria-label={label} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      {options.map((option) => (
        <Link
          key={option.value}
          href={option.href}
          aria-current={value === option.value ? "page" : undefined}
          className={cn(
            "flex h-10 shrink-0 items-center whitespace-nowrap rounded-control border px-3 text-xs font-medium transition-colors sm:h-9",
            value === option.value
              ? "border-border-strong bg-surface-raised text-foreground"
              : "border-transparent text-muted hover:bg-surface-raised hover:text-foreground",
          )}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
