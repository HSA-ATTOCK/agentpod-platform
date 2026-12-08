import { Info } from "lucide-react";
import type { Metadata } from "next";
import { ExampleCard } from "@/components/examples/example-card";
import { PageHero } from "@/components/marketing/page-hero";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { EXAMPLES, EXAMPLES_DISCLAIMER } from "@/lib/examples/examples";
import { landingSettings } from "@/lib/marketing/public-data";

export const metadata: Metadata = {
  title: "Example projects",
  description: "See what Baba makes before you spend anything: a café website, a weekly sales report, supplier email replies and a week of social posts.",
};

export default async function ExamplesPage() {
  const { requireApproval } = await landingSettings();
  return (
    <>
      <PageHero
        eyebrow="Example projects"
        title="See what Baba makes"
        description="Finished work for a made-up café, ready to open. Look through the website, read the report, download the files: no account needed, and nothing to pay."
      />
      <section aria-label="Examples" className="pb-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            {EXAMPLES.map((example) => (
              <li key={example.slug}>
                <ExampleCard example={example} />
              </li>
            ))}
          </ul>
          <p role="note" className="mx-auto mt-10 flex max-w-3xl items-start gap-3 rounded-control border border-border bg-surface p-4 text-sm leading-relaxed text-muted">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
            {EXAMPLES_DISCLAIMER}
          </p>
        </div>
      </section>
      <section className="border-t border-border py-16">
        <div className="mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="text-2xl font-bold text-foreground sm:text-3xl">Want this for your business?</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted">Describe what you need in plain words and Baba brings in the right specialists.</p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            {requireApproval ? (
              <ButtonLink href={`${routes.home}?ref=examples#waitlist`} size="lg" className="w-full sm:w-auto">
                Join the waitlist
              </ButtonLink>
            ) : (
              <ButtonLink href={routes.signUp} size="lg" className="w-full sm:w-auto">
                Get started
              </ButtonLink>
            )}
            <ButtonLink href={routes.signIn} variant="secondary" size="lg" className="w-full sm:w-auto">
              Sign in
            </ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
