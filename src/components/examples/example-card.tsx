import { ArrowRight, BarChart3, Globe, Mail, Megaphone } from "lucide-react";
import Link from "next/link";
import { routes } from "@/config/routes";
import type { Example } from "@/lib/examples/examples";

export const EXAMPLE_ICONS = { globe: Globe, chart: BarChart3, mail: Mail, megaphone: Megaphone } as const;

/** A card linking to one example project's page. */
export function ExampleCard({ example, compact = false }: { example: Example; compact?: boolean }) {
  const Icon = EXAMPLE_ICONS[example.icon];
  return (
    <Link
      href={`${routes.examples}/${example.slug}`}
      className="group flex h-full flex-col gap-2 rounded-card border border-border bg-surface p-5 transition-colors hover:border-border-strong hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span className="mb-1 flex size-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
        <Icon aria-hidden="true" className="size-4.5" />
      </span>
      <span className="text-base font-semibold text-foreground">{example.title}</span>
      {!compact && <span className="text-sm leading-relaxed text-muted">{example.summary}</span>}
      <span className="mt-auto inline-flex items-center gap-1 pt-2 text-sm font-medium text-accent">
        Open the example <ArrowRight aria-hidden="true" className="size-3.5 transition-transform group-hover:translate-x-0.5" />
      </span>
    </Link>
  );
}
