"use client";

import { BarChart3, Bot, Check, Code2, Handshake, Headset, Landmark, Megaphone, Palette, PenLine, Scale, Search, Share2, ShieldCheck, Smartphone, UserPlus, X } from "lucide-react";
import { initials, teamSummary, type TeamMember } from "@/lib/chat/team";
import { cn } from "@/lib/utils";

/** Each specialist's look on the board. Custom agents get the robot and initials. */
const LOOK: Record<string, { icon: typeof Bot; tone: string }> = {
  "Research Analyst": { icon: Search, tone: "bg-sky-500/15 text-sky-400 ring-sky-400/50" },
  Writer: { icon: PenLine, tone: "bg-violet-500/15 text-violet-400 ring-violet-400/50" },
  "Data Analyst": { icon: BarChart3, tone: "bg-cyan-500/15 text-cyan-400 ring-cyan-400/50" },
  "Finance Analyst": { icon: Landmark, tone: "bg-emerald-500/15 text-emerald-400 ring-emerald-400/50" },
  "Marketing & SEO": { icon: Megaphone, tone: "bg-orange-500/15 text-orange-400 ring-orange-400/50" },
  "UI/UX Designer": { icon: Palette, tone: "bg-pink-500/15 text-pink-400 ring-pink-400/50" },
  "Website Builder": { icon: Code2, tone: "bg-lime-500/15 text-lime-400 ring-lime-400/50" },
  "Mobile App Builder": { icon: Smartphone, tone: "bg-indigo-500/15 text-indigo-400 ring-indigo-400/50" },
  "QA Reviewer": { icon: ShieldCheck, tone: "bg-amber-500/15 text-amber-400 ring-amber-400/50" },
  "Sales & Outreach": { icon: Handshake, tone: "bg-teal-500/15 text-teal-400 ring-teal-400/50" },
  "Customer Support": { icon: Headset, tone: "bg-blue-500/15 text-blue-400 ring-blue-400/50" },
  "Legal & Policy Drafter": { icon: Scale, tone: "bg-slate-500/15 text-slate-300 ring-slate-300/50" },
  "Social Media Manager": { icon: Share2, tone: "bg-fuchsia-500/15 text-fuchsia-400 ring-fuchsia-400/50" },
  "HR & Recruiting": { icon: UserPlus, tone: "bg-rose-500/15 text-rose-400 ring-rose-400/50" },
};

/**
 * The team at work: one avatar per specialist on the task, with what each is doing right now.
 * Working ones pulse; finished ones get a tick.
 */
export function TeamBoard({ members }: { members: readonly TeamMember[] }) {
  if (members.length === 0) return null;
  return (
    <section aria-label="Specialists working on this task" className="mb-1 w-full min-w-0 rounded-card border border-border bg-surface/60 p-2.5">
      <p className="mb-2 flex items-center gap-2 px-1 text-xs font-semibold text-muted">
        <span className="text-foreground">Team at work</span>
        <span aria-hidden="true">·</span>
        <span>{teamSummary(members)}</span>
      </p>
      <ul className="flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:thin]">
        {members.map((m) => {
          const look = LOOK[m.agent] ?? { icon: Bot, tone: "bg-surface-raised text-foreground ring-border-strong" };
          const Icon = look.icon;
          return (
            <li
              key={m.id}
              data-status={m.status}
              className={cn(
                "baba-fade flex min-w-44 max-w-60 shrink-0 items-center gap-2.5 rounded-lg border border-border bg-background/60 px-2.5 py-2",
                m.status !== "working" && "opacity-70",
              )}
            >
              <span className="relative shrink-0">
                <span className={cn("flex size-9 items-center justify-center rounded-full ring-2", look.tone, m.status === "working" && "team-avatar-working")}>
                  {LOOK[m.agent] ? <Icon aria-hidden="true" className="size-4" /> : <span className="text-xs font-bold">{initials(m.agent)}</span>}
                </span>
                {m.status !== "working" && (
                  <span
                    className={cn(
                      "absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full ring-2 ring-background",
                      m.status === "done" ? "bg-success text-background" : "bg-danger text-background",
                    )}
                  >
                    {m.status === "done" ? <Check aria-hidden="true" className="size-2.5" strokeWidth={3} /> : <X aria-hidden="true" className="size-2.5" strokeWidth={3} />}
                  </span>
                )}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-foreground">{m.agent}</span>
                <span key={m.doing} className={cn("baba-fade block truncate text-xs", m.status === "working" ? "text-muted" : "text-subtle")}>
                  {m.doing}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
