import { ArrowLeft, Download, ExternalLink, Info, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ExampleCard } from "@/components/examples/example-card";
import { DemoPlayer } from "@/components/marketing/demo-player";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { SOCIAL_POSTS, SUPPLIER_REPLIES, exampleFacts } from "@/lib/examples/example-content";
import { EXAMPLES, EXAMPLES_DISCLAIMER, exampleBySlug, tryHref, type Example } from "@/lib/examples/examples";
import { EXAMPLE_VIDEOS } from "@/lib/marketing/demo-videos";
import { landingSettings } from "@/lib/marketing/public-data";
import { cn } from "@/lib/utils";

export function generateStaticParams() {
  return EXAMPLES.map((e) => ({ slug: e.slug }));
}

export async function generateMetadata({ params }: PageProps<"/examples/[slug]">): Promise<Metadata> {
  const example = exampleBySlug((await params).slug);
  if (!example) return { title: "Example not found" };
  return { title: `${example.title} (example project)`, description: example.summary };
}

/** The finished website or report, in a frame. The files have no scripts and their own strict policy (next.config.ts). */
function Preview({ example }: { example: Example }) {
  if (!example.preview) return null;
  return (
    <figure className="overflow-hidden rounded-card border border-border-strong bg-surface shadow-lg shadow-black/10">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-surface-raised px-3 py-2">
        <span aria-hidden="true" className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-border-strong" />
          <span className="size-2.5 rounded-full bg-border-strong" />
          <span className="size-2.5 rounded-full bg-border-strong" />
        </span>
        <a
          href={example.preview.src}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-xs font-medium text-muted hover:bg-surface hover:text-foreground"
        >
          Open full page <ExternalLink aria-hidden="true" className="size-3.5" />
        </a>
      </div>
      <iframe
        src={example.preview.src}
        title={example.preview.title}
        loading="lazy"
        sandbox=""
        referrerPolicy="same-origin"
        className={cn("block w-full bg-white", example.preview.height === "tall" ? "h-[560px] sm:h-[680px]" : "h-[420px]")}
      />
      <figcaption className="border-t border-border px-3 py-2 text-xs text-subtle">
        {example.slug === "cafe-website" ? "The website works inside this frame: try the menu and visit pages." : "Scroll inside the frame to see the whole page."}
      </figcaption>
    </figure>
  );
}

function SocialPosts() {
  return (
    <ol className="space-y-3" aria-label="The week's posts">
      {SOCIAL_POSTS.map((p) => (
        <li key={`${p.day}-${p.platform}`} className="rounded-card border border-border bg-surface p-4">
          <p className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-subtle">
            <span className="text-foreground">{p.day}</span>
            <span aria-hidden="true">·</span>
            <span>{p.platform}</span>
          </p>
          <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">{p.post}</p>
          {p.hashtags && <p className="mt-2 break-words text-sm text-accent">{p.hashtags}</p>}
          {p.imageIdea && (
            <p className="mt-2 text-xs text-muted">
              <span className="font-semibold">Photo idea:</span> {p.imageIdea}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

function SupplierReplies() {
  return (
    <ol className="space-y-5" aria-label="Emails and draft replies">
      {SUPPLIER_REPLIES.map((r) => (
        <li key={r.subject} className="overflow-hidden rounded-card border border-border bg-surface">
          <div className="border-b border-border bg-surface-raised p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-subtle">Their email</p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {r.from}: {r.subject}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-muted">{r.received}</p>
          </div>
          <div className="p-4">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-accent">
              <Sparkles aria-hidden="true" className="size-3.5" /> Draft reply, waiting for approval
            </p>
            <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">{r.reply}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export default async function ExamplePage({ params }: PageProps<"/examples/[slug]">) {
  const example = exampleBySlug((await params).slug);
  if (!example) notFound();
  const { requireApproval } = await landingSettings();
  const others = EXAMPLES.filter((e) => e.slug !== example.slug);
  const facts = exampleFacts(example.slug);

  return (
    <article className="mx-auto max-w-7xl px-4 pb-20 pt-10 sm:px-6 lg:px-8">
      <Link href={routes.examples} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft aria-hidden="true" className="size-4" /> All examples
      </Link>
      <header className="mt-6 max-w-3xl">
        <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-accent">Example project</p>
        <h1 className="text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">{example.title}</h1>
        <p className="mt-4 text-lg leading-relaxed text-muted">{example.summary}</p>
      </header>

      <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {facts.length > 0 && (
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {facts.map((f) => (
                <div key={f.label} className="rounded-card border border-border bg-surface p-4">
                  <dt className="text-xs text-muted">{f.label}</dt>
                  <dd className="mt-1 text-lg font-bold text-foreground">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          <section aria-labelledby="watch-title">
            <h2 id="watch-title" className="mb-3 text-lg font-semibold text-foreground">
              Watch Baba make it
            </h2>
            <DemoPlayer video={EXAMPLE_VIDEOS[example.slug]} title={`Watch Baba make it: ${example.title}`} className="shadow-lg shadow-black/10" />
          </section>
          <Preview example={example} />
          {example.slug === "social-posts" && <SocialPosts />}
          {example.slug === "supplier-replies" && <SupplierReplies />}
        </div>

        <aside className="space-y-6" aria-label="About this example">
          <section className="rounded-card border border-border bg-surface p-5">
            <h2 className="text-sm font-semibold text-foreground">What the café owner asked</h2>
            <blockquote className="mt-3 border-l-2 border-accent pl-3 text-sm leading-relaxed text-muted">{example.request}</blockquote>
          </section>

          <section className="rounded-card border border-border bg-surface p-5">
            <h2 className="text-sm font-semibold text-foreground">How Baba works on it</h2>
            <p className="mt-2 flex flex-wrap gap-1.5" aria-label="Specialists">
              {example.specialists.map((s) => (
                <span key={s} className="rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-xs font-medium text-accent">
                  {s}
                </span>
              ))}
            </p>
            <ol className="mt-4 space-y-3">
              {example.steps.map((step, i) => (
                <li key={step} className="flex gap-3 text-sm leading-relaxed text-muted">
                  <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-raised text-[11px] font-semibold text-foreground">
                    {i + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-card border border-border bg-surface p-5">
            <h2 className="text-sm font-semibold text-foreground">Files</h2>
            <ul className="mt-3 space-y-3">
              {example.files.map((f) => (
                <li key={f.href} className="text-sm">
                  <a href={f.href} download={f.name} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
                    <Download aria-hidden="true" className="size-3.5" /> {f.name}
                  </a>
                  <p className="mt-0.5 text-xs text-muted">{f.description}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-card border border-accent/40 bg-accent/5 p-5">
            <h2 className="text-sm font-semibold text-foreground">Try this for your business</h2>
            <p className="mt-2 text-sm text-muted">Opens a new chat with the request filled in for you to change. Nothing runs until you press send.</p>
            <ButtonLink href={tryHref(example)} fullWidth className="mt-4">
              Try it in Baba
            </ButtonLink>
            {requireApproval && (
              <p className="mt-3 text-center text-xs text-muted">
                New to Baba?{" "}
                <Link href={`${routes.home}?ref=example-${example.slug}#waitlist`} className="font-medium text-accent hover:underline">
                  Join the waitlist
                </Link>
              </p>
            )}
          </section>
        </aside>
      </div>

      <p role="note" className="mt-10 flex max-w-3xl items-start gap-3 rounded-control border border-border bg-surface p-4 text-sm leading-relaxed text-muted">
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
        {EXAMPLES_DISCLAIMER}
      </p>

      <section aria-labelledby="more-examples" className="mt-14 border-t border-border pt-10">
        <h2 id="more-examples" className="mb-5 text-lg font-semibold text-foreground">
          More examples
        </h2>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {others.map((e) => (
            <li key={e.slug}>
              <ExampleCard example={e} compact />
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
