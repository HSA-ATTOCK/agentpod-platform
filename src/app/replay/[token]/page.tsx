import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { Suspense } from "react";
import { ReplayPlayer } from "@/components/replay/replay-player";
import { ButtonLink } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";
import { Spinner } from "@/components/ui/spinner";
import { routes } from "@/config/routes";
import { countReplayView, loadReplay } from "@/lib/replay-server";

// Private links: never listed by search engines
export const metadata: Metadata = {
  title: "Replay",
  description: "Watch, step by step, how Baba did this task.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function Content({ params }: PageProps<"/replay/[token]">) {
  // Read on every visit (a link can be stopped at any time), never from a build-time copy
  await connection();
  const { token } = await params;
  const replay = await loadReplay(token);
  if (!replay) notFound();
  after(() => countReplayView(token).catch(() => {}));
  return <ReplayPlayer title={replay.title} createdAt={replay.createdAt} items={replay.items} />;
}

/** A read-only replay of a chat, shared with a link (Ask Baba → chat menu → Share replay link). */
export default function ReplayPage(props: PageProps<"/replay/[token]">) {
  return (
    <div className="min-h-screen bg-background">
      {/* Its own light header: the marketing navbar follows the address, which a private link shouldn't need */}
      <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Logo />
          <ButtonLink href={routes.signUp} size="sm" variant="secondary">
            Try Baba
          </ButtonLink>
        </div>
      </header>
      <main>
        <Suspense
          fallback={
            <div className="flex min-h-[50vh] items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <Content {...props} />
        </Suspense>
      </main>
    </div>
  );
}
