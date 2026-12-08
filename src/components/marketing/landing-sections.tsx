import { ArrowRight, Clock, Mail, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { ExampleCard } from "@/components/examples/example-card";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { EXAMPLES } from "@/lib/examples/examples";
import { BUILT_IN_DEMO } from "@/lib/marketing/demo-videos";
import type { PublicPlan } from "@/lib/marketing/public-data";
import type { VideoEmbed } from "@/lib/marketing/video";
import { DemoPlayer } from "./demo-player";
import { PlanCards } from "./plan-cards";
import { SectionHeading } from "./section-heading";
import { WaitlistForm } from "./waitlist-form";

const PROVIDER_NAMES = { youtube: "YouTube", vimeo: "Vimeo", loom: "Loom" } as const;

/**
 * The demo video: the admin's own (Admin → Settings → Home page) when one is set, otherwise the
 * one that ships with the site (public/videos, see lib/marketing/demo-videos).
 */
export function DemoVideo({ video }: { video: VideoEmbed | null }) {
  return (
    <section id="demo" aria-labelledby="demo-title" className="scroll-mt-16 border-t border-border py-20">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto mb-10 max-w-3xl text-center">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-accent">Demo</p>
          <h2 id="demo-title" className="text-3xl font-bold text-foreground sm:text-4xl">
            See Baba at work
          </h2>
          <p className="mt-4 text-base text-muted">A short walk-through: one request, the specialists Baba brings in, and the finished result.</p>
        </div>
        {!video ? (
          <DemoPlayer video={BUILT_IN_DEMO} title="Baba demo video" />
        ) : (
          <div className="overflow-hidden rounded-card border border-border-strong bg-black shadow-xl shadow-black/20">
            {video.kind === "iframe" ? (
              <iframe
                src={video.src}
                title={`Baba demo video (${PROVIDER_NAMES[video.provider]})`}
                className="aspect-video w-full"
                loading="lazy"
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
              />
            ) : (
              <video src={video.src} controls preload="metadata" playsInline className="aspect-video w-full">
                Your browser can&apos;t play this video. <a href={video.src}>Download it</a> instead.
              </video>
            )}
          </div>
        )}
        <p className="mt-6 text-center text-sm text-muted">
          <Link href={routes.videos} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
            More videos: each specialist and every part of the app <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </p>
      </div>
    </section>
  );
}

/** The example projects: what Baba makes, open without an account. */
export function ExamplesSection() {
  return (
    <section id="examples" className="scroll-mt-16 border-t border-border py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Example projects"
          title="See what Baba makes, before you spend anything"
          description="Open a finished website, report or set of drafts for a made-up café. No account needed."
        />
        <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {EXAMPLES.map((example) => (
            <li key={example.slug}>
              <ExampleCard example={example} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Pricing from Admin → Plans, on the home page. */
export function PlansSection({ plans, waitlist }: { plans: PublicPlan[]; waitlist: boolean }) {
  return (
    <section id="pricing" aria-label="Pricing" className="scroll-mt-16 border-t border-border py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Pricing"
          title="A plan for every size of business"
          description="Every plan has a monthly limit you control, so Baba never spends more than you've agreed."
        />
        <PlanCards plans={plans} waitlist={waitlist} />
        <p className="mt-8 text-center text-sm text-muted">
          <Link href={routes.pricing} className="font-medium text-accent hover:underline">
            Pricing questions answered
          </Link>{" "}
          · Something specific in mind?{" "}
          <Link href={routes.contact} className="font-medium text-accent hover:underline">
            Talk to us
          </Link>
        </p>
      </div>
    </section>
  );
}

const promises = [
  { icon: Clock, text: "We open places a few at a time, so everyone who joins gets a proper start." },
  { icon: Mail, text: "One email to say you're on the list, then one when your place is ready. Nothing else." },
  { icon: ShieldCheck, text: "Sign up from your invite and your account is ready as soon as you confirm your email." },
];

/** The waitlist (while sign-ups are reviewed) or a plain sign-up call to action. */
export function WaitlistSection({ plans, waitlist }: { plans: PublicPlan[]; waitlist: boolean }) {
  if (!waitlist) {
    return (
      <section id="waitlist" className="scroll-mt-16 border-t border-border py-20">
        <div className="mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="mb-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">Ready to put Baba to work?</h2>
          <p className="mx-auto mb-8 max-w-xl text-base text-muted sm:text-lg">Create your workspace and ask for your first result in minutes.</p>
          <div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
            <ButtonLink href={routes.signUp} size="lg" className="w-full px-8 sm:w-auto">
              Get started <ArrowRight aria-hidden="true" className="size-4" />
            </ButtonLink>
            <ButtonLink href={routes.signIn} variant="secondary" size="lg" className="w-full px-8 sm:w-auto">
              Sign in
            </ButtonLink>
          </div>
        </div>
      </section>
    );
  }
  return (
    <section id="waitlist" aria-labelledby="waitlist-title" className="scroll-mt-16 border-t border-border py-20">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 sm:px-6 lg:grid-cols-5 lg:gap-12 lg:px-8">
        <div className="lg:col-span-2">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-accent">Early access</p>
          <h2 id="waitlist-title" className="text-3xl font-bold text-foreground sm:text-4xl">
            Join the waitlist
          </h2>
          <p className="mt-4 text-base text-muted">
            Baba is opening to new businesses in small groups. Leave your email and tell us what you&apos;d like it to do; we&apos;ll
            invite you as soon as there&apos;s room.
          </p>
          <ul className="mt-8 space-y-4">
            {promises.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-start gap-3 text-sm text-muted">
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
                {text}
              </li>
            ))}
          </ul>
          <p className="mt-8 text-sm text-muted">
            Already invited?{" "}
            <Link href={routes.signIn} className="font-medium text-accent hover:underline">
              Sign in
            </Link>
          </p>
        </div>
        <div className="rounded-card border border-border-strong bg-surface p-6 sm:p-8 lg:col-span-3">
          <WaitlistForm plans={plans.map((p) => ({ key: p.key, name: p.name }))} />
        </div>
      </div>
    </section>
  );
}
