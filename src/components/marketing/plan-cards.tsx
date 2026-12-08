import { CheckList } from "@/components/marketing/icon-card";
import { Badge } from "@/components/ui/badge";
import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { routes } from "@/config/routes";
import type { PublicPlan } from "@/lib/marketing/public-data";
import { cn } from "@/lib/utils";

/**
 * Used only when the database has no public plans (not set up yet, or every plan hidden in
 * Admin → Plans), so the pricing page is never empty. Same keys as the plans the first admin
 * migration creates.
 */
export const FALLBACK_PLANS: PublicPlan[] = [
  {
    key: "trial",
    name: "Free trial",
    description: "Try Baba with real work before you commit.",
    priceLabel: "",
    features: ["Ask Baba with all specialist agents", "Attachments and downloadable files", "Gmail, Drive and Calendar connections"],
    monthlyLimitUsd: 0,
    taskCapUsd: 0,
  },
  {
    key: "starter",
    name: "Starter",
    description: "For individuals and small teams getting started.",
    priceLabel: "",
    features: ["Everything in the free trial", "Saved workflows on a schedule or on demand", "Spending caps per task and per month"],
    monthlyLimitUsd: 0,
    taskCapUsd: 0,
  },
  {
    key: "professional",
    name: "Professional",
    description: "For growing teams that automate everyday work.",
    priceLabel: "",
    features: ["Everything in Starter", "Websites with previews and live publishing", "Database connections", "Workflows triggered by webhook"],
    monthlyLimitUsd: 0,
    taskCapUsd: 0,
  },
  {
    key: "business",
    name: "Business",
    description: "For larger teams with more people and more work.",
    priceLabel: "",
    features: ["Everything in Professional", "Higher usage limits", "Team roles and approvals"],
    monthlyLimitUsd: 0,
    taskCapUsd: 0,
  },
  {
    key: "enterprise",
    name: "Enterprise",
    description: "For organisations with specific needs.",
    priceLabel: "",
    features: ["Limits set to match your usage", "Help setting up connections and workflows", "Custom terms and invoicing"],
    monthlyLimitUsd: 0,
    taskCapUsd: 0,
  },
];

const money = (usd: number) => (Number.isInteger(usd) ? `$${usd.toLocaleString("en-US")}` : `$${usd.toFixed(2)}`);

/** The link on a plan card: the waitlist (with the plan filled in) while sign-ups are reviewed, else sign-up. */
export function planHref(key: string, waitlist: boolean) {
  return waitlist ? `${routes.home}?plan=${encodeURIComponent(key)}#waitlist` : routes.signUp;
}

/**
 * The plans as cards (from Admin → Plans: the public, active ones, in their order). The middle plan
 * of an odd number, or "professional" if there is one, is marked as the popular choice.
 */
export function PlanCards({ plans, waitlist, headingLevel = "h3" }: { plans: PublicPlan[]; waitlist: boolean; headingLevel?: "h2" | "h3" }) {
  const Heading = headingLevel;
  const popular = plans.find((p) => p.key === "professional")?.key ?? (plans.length % 2 === 1 && plans.length > 1 ? plans[(plans.length - 1) / 2].key : null);
  const columns =
    plans.length >= 5 ? "lg:grid-cols-3 xl:grid-cols-5" : plans.length === 4 ? "lg:grid-cols-4" : plans.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2";
  return (
    <ul className={cn("grid grid-cols-1 gap-6 md:grid-cols-2", columns)}>
      {plans.map((plan) => {
        const highlight = plan.key === popular;
        return (
          <li
            key={plan.key}
            className={cn("flex flex-col rounded-card border bg-surface p-6", highlight ? "border-accent/60 shadow-lg shadow-accent/5" : "border-border")}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <Heading className="text-lg font-semibold text-foreground">{plan.name}</Heading>
              {highlight && <Badge tone="accent">Popular</Badge>}
            </div>
            {plan.priceLabel && <p className="mb-2 text-2xl font-bold tracking-tight text-foreground">{plan.priceLabel}</p>}
            {plan.description && <p className="mb-4 text-sm leading-relaxed text-muted">{plan.description}</p>}
            {plan.monthlyLimitUsd > 0 && (
              <p className="mb-4 text-xs text-subtle">
                AI usage up to {money(plan.monthlyLimitUsd)} a month
                {plan.taskCapUsd > 0 && <>; Baba checks with you before a task goes over {money(plan.taskCapUsd)}</>}
              </p>
            )}
            {plan.features.length > 0 && <CheckList items={plan.features} className="mb-8" />}
            {waitlist ? (
              // A full page load (not a client-side link), so the waitlist form reads the plan from the address
              <a href={planHref(plan.key, true)} className={buttonClasses({ variant: highlight ? "primary" : "secondary", fullWidth: true, className: "mt-auto" })}>
                Join the waitlist
              </a>
            ) : (
              <ButtonLink href={routes.signUp} variant={highlight ? "primary" : "secondary"} fullWidth className="mt-auto">
                Get started
              </ButtonLink>
            )}
          </li>
        );
      })}
    </ul>
  );
}
