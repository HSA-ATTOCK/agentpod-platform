import { Check, Zap } from "lucide-react";
import type { Metadata } from "next";
import { AuthFooterLink } from "@/components/auth/auth-footer-link";
import { AuthHeading } from "@/components/auth/auth-heading";
import { AuthSplitLayout } from "@/components/auth/auth-split-layout";
import { Suspense } from "react";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { routes } from "@/config/routes";

export const metadata: Metadata = { title: "Sign up", robots: { index: true, follow: true }, alternates: { canonical: "/sign-up" } };

const highlights = [
  "Agents for sales, support, operations, marketing and research",
  "Human approval before sensitive actions",
  "A private workspace for your business and team",
];

type SearchParams = Promise<{ email?: string | string[] }>;

/** Invite links carry the invited email (?email=), filled in for the user. */
async function InvitedSignUpForm({ searchParams }: { searchParams: SearchParams }) {
  const { email } = await searchParams;
  return <SignUpForm invitedEmail={typeof email === "string" ? email.slice(0, 320) : ""} />;
}

export default function SignUpPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <AuthSplitLayout
      badge={{ icon: Zap, label: "Get started" }}
      headline="Start building your company's AI workforce."
      description="Create agents for lead research, support triage, document processing and operations, with a full history of everything they do."
      extras={
        <ul className="space-y-2.5 pt-4 text-xs text-muted">
          {highlights.map((item) => (
            <li key={item} className="flex items-center gap-2">
              <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      }
      footnote="Built for small and medium-sized businesses."
      mobileLink={{ href: routes.home, label: "Back to home" }}
    >
      <AuthHeading
        title="Create your account"
        subtitle="Set up your Baba workspace in a few minutes."
      />
      {/* The same form while the address is read, so the page doesn't jump when it appears */}
      <Suspense fallback={<SignUpForm />}>
        <InvitedSignUpForm searchParams={searchParams} />
      </Suspense>
      <AuthFooterLink text="Already have an account?" href={routes.signIn} linkLabel="Sign in" />
    </AuthSplitLayout>
  );
}
