import { Info } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { DemoPlayer } from "@/components/marketing/demo-player";
import { PageHero } from "@/components/marketing/page-hero";
import { SectionHeading } from "@/components/marketing/section-heading";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { mainAgent, specialists } from "@/config/team";
import { AGENT_VIDEOS, agentAnchor, BUILT_IN_DEMO, FEATURE_VIDEOS, videoLength } from "@/lib/marketing/demo-videos";

export const metadata: Metadata = {
  title: "Video guide",
  description:
    "Short videos of Baba at work: each specialist (research, writing, data, websites, apps, design, checking, marketing and finance) and every part of the app, from approvals and workflows to integrations, memory and costs.",
};

const total = [BUILT_IN_DEMO, ...Object.values(AGENT_VIDEOS), ...FEATURE_VIDEOS].reduce((sum, v) => sum + v.seconds, 0);

export default function VideosPage() {
  const team = specialists.filter((s) => s.status === "active" && AGENT_VIDEOS[s.id]);
  const comingSoon = specialists.filter((s) => s.status === "coming_soon");

  return (
    <>
      <PageHero
        eyebrow="Video guide"
        title="Watch Baba at work"
        description={`Short videos of every specialist and every part of the app, about ${Math.round(total / 60)} minutes in all. Each one has captions on screen and no sound, so you can watch anywhere.`}
      >
        <ButtonLink href="#start" size="lg" className="w-full sm:w-auto">
          Start here
        </ButtonLink>
        <ButtonLink href="#team" variant="secondary" size="lg" className="w-full sm:w-auto">
          Meet the team
        </ButtonLink>
        <ButtonLink href="#how-to" variant="secondary" size="lg" className="w-full sm:w-auto">
          How to use Baba
        </ButtonLink>
      </PageHero>

      <section id="start" aria-labelledby="start-title" className="scroll-mt-20 border-t border-border py-16">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto mb-10 max-w-3xl text-center">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-accent">Start here</p>
            <h2 id="start-title" className="text-3xl font-bold text-foreground sm:text-4xl">
              Baba in {videoLength(BUILT_IN_DEMO.seconds)}
            </h2>
            <p className="mt-4 text-base text-muted">
              One request, the specialists Baba brings in, an approval before anything goes live, and the finished result.
            </p>
          </div>
          <DemoPlayer video={BUILT_IN_DEMO} title="Baba demo video" />
          <p role="note" className="mx-auto mt-8 flex max-w-3xl items-start gap-3 rounded-control border border-border bg-surface p-4 text-sm leading-relaxed text-muted">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
            <span>
              Every video was recorded in Baba&apos;s real screens with sample data for a made-up café, Larkspur Café &amp; Bakery. The chats in them are
              scripted so they always show the same thing; in your own workspace Baba works on your real requests, files and connected tools, and the wording,
              time and cost will differ.
            </span>
          </p>
        </div>
      </section>

      <section id="team" aria-labelledby="team-title" className="scroll-mt-20 border-t border-border py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Meet the team"
            title="Each specialist at work"
            description={`You only talk to ${mainAgent.name}. It hands each part of a job to the right specialist; here's what each one does.`}
          />
          <ul className="grid grid-cols-1 gap-x-6 gap-y-12 md:grid-cols-2">
            {team.map((member) => (
              <li key={member.id} id={agentAnchor(member.id)} className="scroll-mt-20">
                <h3 className="flex items-center gap-2 text-lg font-semibold text-foreground">
                  <member.icon aria-hidden="true" className="size-5 text-accent" />
                  {member.name}
                </h3>
                <p className="mb-4 mt-1 text-sm leading-relaxed text-muted">{member.job}</p>
                <DemoPlayer video={AGENT_VIDEOS[member.id]} title={`${member.name} video`} />
              </li>
            ))}
          </ul>
          {comingSoon.length > 0 && (
            <p className="mt-10 text-center text-sm text-muted">
              Coming soon: {comingSoon.map((s) => s.name).join(", ")}. We&apos;ll add a video when it&apos;s ready.
            </p>
          )}
        </div>
      </section>

      <section id="how-to" aria-labelledby="how-to-title" className="scroll-mt-20 border-t border-border py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="How to use Baba"
            title="Every part of the app"
            description="From your first chat to approvals, schedules, connected tools, memory, costs and your team."
          />
          <nav aria-label="Videos in this section" className="mx-auto -mt-6 mb-12 flex max-w-4xl flex-wrap justify-center gap-2">
            {FEATURE_VIDEOS.map((v) => (
              <Link
                key={v.slug}
                href={`#${v.slug}`}
                className="rounded-full border border-border px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-strong hover:text-foreground"
              >
                {v.title}
              </Link>
            ))}
          </nav>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-12 md:grid-cols-2">
            {FEATURE_VIDEOS.map((v) => (
              <li key={v.slug} id={v.slug} className="scroll-mt-20">
                <h3 className="text-lg font-semibold text-foreground">{v.title}</h3>
                <p className="mb-4 mt-1 text-sm leading-relaxed text-muted">{v.summary}</p>
                <DemoPlayer video={v} title={`${v.title} video`} />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="border-t border-border py-16">
        <div className="mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="text-2xl font-bold text-foreground sm:text-3xl">See the finished work</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted">
            Open the website, read the report and download the files Baba made in the example projects. No account needed.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <ButtonLink href={routes.examples} size="lg" className="w-full sm:w-auto">
              Example projects
            </ButtonLink>
            <ButtonLink href={routes.aiAgents} variant="secondary" size="lg" className="w-full sm:w-auto">
              About the AI agents
            </ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
