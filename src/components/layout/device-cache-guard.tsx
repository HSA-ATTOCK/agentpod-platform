"use client";

import { useEffect } from "react";
import { routes } from "@/config/routes";
import { claimDeviceCache, clearDeviceCache } from "@/lib/chat/device-cache";
import { forgetDeviceOnSignOut } from "@/lib/pwa/client";

/**
 * Looks after the copy of recent chats kept on this device (see lib/chat/device-cache):
 * it belongs to whoever is signed in, and is deleted when they sign out. Signing out also turns off
 * Baba's notifications on this device, so the next person here doesn't get them.
 */
export function DeviceCacheGuard({ userId }: { userId: string }) {
  useEffect(() => {
    void claimDeviceCache(userId);
  }, [userId]);

  useEffect(() => {
    // Every "Sign out" button is a form posting to /auth/sign-out: clear the copy first, then sign out
    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
      if (new URL(form.action, window.location.href).pathname !== routes.signOut) return;
      event.preventDefault();
      void Promise.allSettled([clearDeviceCache(), forgetDeviceOnSignOut()]).finally(() => form.submit());
    }
    document.addEventListener("submit", onSubmit);
    return () => document.removeEventListener("submit", onSubmit);
  }, []);

  return null;
}
