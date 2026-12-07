"use client";

import { Check, LogOut } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { Logo } from "@/components/ui/logo";
import { appNavigation, appSecondaryNavigation } from "@/config/navigation";
import { routes } from "@/config/routes";
import { switchWorkspace } from "@/lib/data/workspace-cookie";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { UserProfile } from "@/types";
import { MobileSearch } from "./global-search";
import { NotificationsMenu } from "./notifications-menu";
import type { PendingInvite, SwitcherWorkspace } from "./workspace-switcher";
import { DeclineInvite, NewWorkspace } from "./workspace-actions";

type AppMobileHeaderProps = {
  workspace: SwitcherWorkspace;
  workspaces: SwitcherWorkspace[];
  invites: PendingInvite[];
  user: UserProfile;
};

/** Slim top bar for phones and tablets, with a user menu behind the avatar. */
export function AppMobileHeader({ workspace, workspaces, invites, user }: AppMobileHeaderProps) {
  const [open, setOpen] = useState(false);
  const [joining, setJoining] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Close the menu on outside click or Escape
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-surface pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] lg:hidden">
      <Logo size="sm" href={routes.dashboard} />

      <div className="flex items-center gap-1">
        <MobileSearch workspaceId={workspace.id} />
        <NotificationsMenu workspaceId={workspace.id} />

        <div ref={containerRef} className="relative">
          <button
            ref={buttonRef}
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label="Open account menu"
            aria-expanded={open}
            aria-controls="mobile-user-menu"
            className="flex size-11 items-center justify-center rounded-full"
          >
            <Avatar name={user.fullName} src={user.avatarUrl} />
          </button>

          {open && (
            <div
              id="mobile-user-menu"
              className="absolute right-0 z-50 mt-1 max-h-[calc(100dvh-8.5rem-env(safe-area-inset-bottom))] w-64 overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface-raised p-2 text-sm shadow-xl"
            >
              <div className="mb-1 border-b border-border px-3 py-2">
                <p className="font-semibold text-foreground">{user.fullName}</p>
                <p className="truncate text-xs text-subtle">{user.email}</p>
              </div>
              <ul aria-label="Workspaces" className="mb-1 border-b border-border pb-1">
                {workspaces.map((ws) => (
                  <li key={ws.id}>
                    <button
                      type="button"
                      onClick={() => (ws.id === workspace.id ? setOpen(false) : switchWorkspace(ws.id))}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-3 py-2.5 text-left text-muted hover:bg-border hover:text-foreground"
                    >
                      <span className="truncate">{ws.name}</span>
                      {ws.id === workspace.id && <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />}
                    </button>
                  </li>
                ))}
                {invites.map((invite) => (
                  <li key={invite.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="truncate text-xs text-muted">Invite: {invite.workspaceName}</span>
                    <span className="flex shrink-0 items-center gap-1">
                    <DeclineInvite inviteId={invite.id} workspaceName={invite.workspaceName} disabled={joining !== null} onError={setJoinError} />
                    <button
                      type="button"
                      disabled={joining !== null}
                      onClick={async () => {
                        setJoining(invite.id);
                        setJoinError(null);
                        const { data, error } = await getSupabaseBrowser().rpc("accept_invite", { invite_id: invite.id });
                        if (data) return switchWorkspace(data);
                        setJoining(null);
                        setJoinError(error?.message ?? "Couldn't join. The invite may have expired.");
                      }}
                      className="min-h-9 shrink-0 rounded-md bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground disabled:opacity-60"
                    >
                      {joining === invite.id ? "Joining…" : "Join"}
                    </button>
                    </span>
                  </li>
                ))}
                <li>
                  <NewWorkspace className="px-3" />
                </li>
              </ul>
              {joinError && (
                <p role="alert" className="px-3 pb-2 text-xs text-danger">
                  {joinError}
                </p>
              )}
              {/* Pages that aren't in the bottom tab bar */}
              <nav aria-label="More pages" className="border-b border-border pb-1">
                {appNavigation
                  .filter((item) => !item.inTabBar)
                  .map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setOpen(false)}
                      className="flex items-center gap-2.5 rounded-md px-3 py-2.5 text-muted hover:bg-border hover:text-foreground"
                    >
                      <item.icon aria-hidden="true" className="size-4" />
                      {item.label}
                    </Link>
                  ))}
              </nav>
              <nav aria-label="Account">
                {appSecondaryNavigation.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setOpen(false)}
                    className="flex items-center gap-2.5 rounded-md px-3 py-2.5 text-muted hover:bg-border hover:text-foreground"
                  >
                    <item.icon aria-hidden="true" className="size-4" />
                    {item.label}
                  </Link>
                ))}
                {user.isPlatformAdmin && (
                  <Link href={routes.admin} className="flex items-center rounded-md px-3 py-2.5 font-medium text-warning hover:bg-border">
                    Platform admin
                  </Link>
                )}
              </nav>
              <div className="my-1 border-t border-border" />
              <form action={routes.signOut} method="post">
                <button
                  type="submit"
                  className="flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-danger hover:bg-border"
                >
                  <LogOut aria-hidden="true" className="size-4" />
                  Sign out
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
