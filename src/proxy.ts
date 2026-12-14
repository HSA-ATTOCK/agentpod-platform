import { NextResponse, type NextRequest } from "next/server";
import { routes } from "@/config/routes";
import { isAllowedAppRequest } from "@/lib/app-host";
import { publicUrl } from "@/lib/origin";
import { WORKSPACE_COOKIE } from "@/lib/data/workspace-cookie";
import { refreshSession } from "@/lib/supabase/proxy";

// The format of Next.js's server action IDs (checked against next/dist/shared/lib/server-reference-info.js)
export const SERVER_ACTION_ID = /^[0-9a-f]{42}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Pages that need a signed-in user
const PROTECTED = [
  routes.ask,
  routes.dashboard,
  routes.agents,
  routes.workflows,
  routes.projects,
  routes.integrations,
  routes.activity,
  routes.settings,
  routes.profile,
  routes.resetPassword,
  routes.twoFactor,
  routes.memory,
  routes.sites,
  routes.usage,
  routes.approvals,
  routes.reviews,
  routes.pending,
  routes.admin,
];

// Pages a signed-in user doesn't need (sent on to the app instead)
const GUEST_ONLY = [routes.signIn, routes.signUp];

const matches = (path: string, list: readonly string[]) =>
  list.some((route) => path === route || path.startsWith(`${route}/`));

/**
 * Runs before every page: keeps the Supabase session fresh and
 * redirects people who aren't signed in away from the app.
 * The pages and API routes check the user again themselves — this is only the first gate.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Only on Baba's own address: someone else's domain pointed at Baba's servers gets nothing
  if (!isAllowedAppRequest({ host: request.headers.get("host"), forwardedHost: request.headers.get("x-forwarded-host"), path })) {
    return new NextResponse("This address isn't connected to Baba.", {
      status: 421,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
    });
  }
  // A server action call names the action with a 42-character hex ID that Next.js made at build
  // time. Anything else is a made-up request (bots probe for old Next.js weaknesses with "x", "y"…):
  // refuse it here, before Next.js has to.
  const action = request.headers.get("next-action");
  if (action !== null && !SERVER_ACTION_ID.test(action)) {
    return new NextResponse("Bad request", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const { response, userId } = await refreshSession(request);

  if (!userId && matches(path, PROTECTED)) {
    const url = publicUrl(request, routes.signIn);
    url.searchParams.set("next", path + request.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if (userId && matches(path, GUEST_ONLY)) {
    return NextResponse.redirect(publicUrl(request, routes.ask));
  }

  // A link to a chat in another workspace (from a notification or an email): switch to that
  // workspace first. Only a workspace the person belongs to is ever used (checked on the server).
  const ws = request.nextUrl.searchParams.get("ws");
  if (userId && path === routes.ask && ws) {
    const url = publicUrl(request, path);
    request.nextUrl.searchParams.forEach((value, key) => {
      if (key !== "ws") url.searchParams.append(key, value);
    });
    const redirect = NextResponse.redirect(url);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    if (UUID.test(ws)) redirect.cookies.set(WORKSPACE_COOKIE, ws, { path: "/", maxAge: 31536000, sameSite: "lax" });
    return redirect;
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except static files, images, videos and the installed app's own files (service
    // worker, offline page, manifest), which must load even when the session can't be refreshed
    "/((?!_next/static|_next/image|favicon.ico|sw\\.js$|offline\\.html$|manifest\\.webmanifest$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|mp4|webm)$).*)",
  ],
};
