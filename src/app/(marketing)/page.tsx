import { Features } from "@/components/marketing/features";
import { Hero } from "@/components/marketing/hero";
import { HowItWorks } from "@/components/marketing/how-it-works";
import { DemoVideo, ExamplesSection, PlansSection, WaitlistSection } from "@/components/marketing/landing-sections";
import { FALLBACK_PLANS } from "@/components/marketing/plan-cards";
import { Trust } from "@/components/marketing/trust";
import { UseCases } from "@/components/marketing/use-cases";
import { landingSettings, publicPlans } from "@/lib/marketing/public-data";
import { videoEmbed } from "@/lib/marketing/video";

/**
 * The public home page. The plans, whether sign-ups go through the waitlist and the admin's own demo
 * video come from Admin (Settings and Plans); they're cached and refreshed as soon as an admin saves.
 * Without an admin video the home page plays the one that ships with the site.
 */
export default async function HomePage() {
  const [settings, fromDb] = await Promise.all([landingSettings(), publicPlans()]);
  const plans = fromDb.length ? fromDb : FALLBACK_PLANS;
  const video = videoEmbed(settings.demoVideoUrl);
  const waitlist = settings.requireApproval;
  return (
    <>
      <Hero waitlist={waitlist} hasDemo />
      <DemoVideo video={video} />
      <ExamplesSection />
      <Features />
      <UseCases />
      <HowItWorks />
      <PlansSection plans={plans} waitlist={waitlist} />
      <Trust />
      <WaitlistSection plans={plans} waitlist={waitlist} />
    </>
  );
}
