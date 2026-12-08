import { Info } from "lucide-react";
import type { Metadata } from "next";
import { PageHero } from "@/components/marketing/page-hero";
import { FALLBACK_PLANS, PlanCards } from "@/components/marketing/plan-cards";
import { SectionHeading } from "@/components/marketing/section-heading";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { landingSettings, publicPlans } from "@/lib/marketing/public-data";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Baba plans for every size of business, from a free trial to Enterprise. Pricing is being finalised; during early access our team sets up your plan.",
};

const faqs = (waitlist: boolean) => [
  {
    question: "How does early access work?",
    answer: waitlist
      ? "Join the waitlist on our home page with your email. We open places a few at a time; when yours is ready we email you a sign-up link, and your account is ready as soon as you confirm your email. We'll agree a plan with you during setup."
      : "Create an account and confirm your email, and you can start straight away. We'll agree a plan with you during setup.",
  },
  {
    question: "How will I be charged during early access?",
    answer:
      "During early access, usage is billed at cost and plans are set up by our team. Where a plan can be paid by card, the workspace owner does it on the Usage page; otherwise our team agrees the details with you directly.",
  },
  {
    question: "Can I control how much Baba spends?",
    answer:
      "Yes. Every task has a spending cap and your workspace has a monthly limit, both set by you. When a task reaches its cap it pauses and waits for you to decide whether to continue.",
  },
  {
    question: "Why don't all plans show a price?",
    answer:
      "Pricing is being finalised, and the features of each plan may change before launch. Contact us if you'd like to talk about what fits your business.",
  },
];

/** The plans come from Admin → Plans (the public, active ones); the fixed list is shown only if there are none. */
export default async function PricingPage() {
  const [fromDb, settings] = await Promise.all([publicPlans(), landingSettings()]);
  const plans = fromDb.length ? fromDb : FALLBACK_PLANS;
  const waitlist = settings.requireApproval;
  return (
    <>
      <PageHero
        eyebrow="Pricing"
        title="Plans for every size of business"
        description="Start with a free trial and grow into the plan that fits your team."
      />

      <section className="pb-20" aria-label="Plans">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div
            role="note"
            className="mx-auto mb-10 flex max-w-3xl items-start gap-3 rounded-control border border-info/30 bg-info/10 p-4 text-sm leading-relaxed text-muted"
          >
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
            <p>
              <strong className="text-foreground">Pricing is being finalised.</strong> During early access, usage is
              billed at cost and plans are set up by our team.
            </p>
          </div>

          <PlanCards plans={plans} waitlist={waitlist} headingLevel="h2" />
        </div>
      </section>

      <section className="border-t border-border py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <SectionHeading eyebrow="Questions" title="Pricing questions" />
          <div className="space-y-3">
            {faqs(waitlist).map((faq) => (
              <details key={faq.question} className="group rounded-card border border-border bg-surface p-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-semibold text-foreground [&::-webkit-details-marker]:hidden">
                  <h3>{faq.question}</h3>
                  <span aria-hidden="true" className="text-xl leading-none text-muted transition-transform group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-muted">{faq.answer}</p>
              </details>
            ))}
          </div>
          <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <ButtonLink href={waitlist ? `${routes.home}#waitlist` : routes.signUp} size="lg" className="w-full sm:w-auto">
              {waitlist ? "Join the waitlist" : "Get started"}
            </ButtonLink>
            <ButtonLink href={routes.contact} variant="secondary" size="lg" className="w-full sm:w-auto">
              Contact us
            </ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
