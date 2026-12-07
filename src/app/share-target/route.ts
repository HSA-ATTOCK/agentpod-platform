import { NextResponse } from "next/server";
import { routes } from "@/config/routes";
import { publicUrl } from "@/lib/origin";

/**
 * POST /share-target — something shared into Baba from another app (Android Share menu).
 * Normally Baba's service worker (public/sw.js) answers this itself and keeps the files on the
 * phone. If it isn't running yet, the shared text still reaches Ask Baba (files can't be kept here).
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const part = (name: string) => {
    const value = form?.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const prompt = [part("title"), part("text"), part("url")]
    // Apps fill these in differently (a link is often inside "text"): keep each piece once
    .filter((v, i, all) => v && all.indexOf(v) === i && !all.some((other, j) => j !== i && other.length > v.length && other.includes(v)))
    .join("\n")
    .slice(0, 10000);
  const target = publicUrl(request, routes.ask);
  if (prompt) target.searchParams.set("prompt", prompt);
  return NextResponse.redirect(target, 303);
}

/** Opening the address directly just goes to Ask Baba. */
export function GET(request: Request) {
  return NextResponse.redirect(publicUrl(request, routes.ask), 303);
}
