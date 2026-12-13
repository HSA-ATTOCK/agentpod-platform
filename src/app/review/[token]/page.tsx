import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { Suspense } from "react";
import { ReviewBoard } from "@/components/review/review-board";
import { Logo } from "@/components/ui/logo";
import { Spinner } from "@/components/ui/spinner";
import { countReviewView, loadReview } from "@/lib/sites/review-server";

// Private links: never listed by search engines
export const metadata: Metadata = {
  title: "Website review",
  description: "Look at the website and leave your comments.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function Content({ params }: PageProps<"/review/[token]">) {
  // Read on every visit (a link can be stopped at any time), never from a build-time copy
  await connection();
  const { token } = await params;
  const review = await loadReview(token);
  if (!review) notFound();
  after(() => countReviewView(token).catch(() => {}));
  return <ReviewBoard token={token} siteName={review.siteName} previewUrl={review.previewUrl} version={review.version} initialComments={review.comments} />;
}

/** A client's review page for a website preview (the website page → Client review → Share). No account needed. */
export default function ReviewPage(props: PageProps<"/review/[token]">) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="border-b border-border bg-background">
        <div className="flex h-12 items-center justify-between px-4">
          <Logo />
          <span className="text-xs text-muted">Website review</span>
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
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
