import type { ReactNode } from "react";
import { MarketingFooter } from "@/components/marketing/marketing-footer";
import { MarketingNavbar } from "@/components/marketing/marketing-navbar";
import { landingSettings } from "@/lib/marketing/public-data";

export default async function MarketingLayout({ children }: { children: ReactNode }) {
  const { requireApproval } = await landingSettings();
  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <MarketingNavbar waitlist={requireApproval} />
      <main className="flex-1">{children}</main>
      <MarketingFooter />
    </div>
  );
}
