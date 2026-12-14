import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { ReviewsView } from "@/components/reviews/reviews-view";

export const metadata: Metadata = { title: "Google reviews" };

export default function Page() {
  return (
    <div className="space-y-6">
      <PageHeader title="Google reviews" description="Reviews on your Google Business Profile. Baba drafts a reply; you check it, edit it and post it." />
      <ReviewsView />
    </div>
  );
}
