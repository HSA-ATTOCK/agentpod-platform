import { bookingPageGet, bookingPagePost } from "@/lib/bookings/public-pages";

/**
 * /book/<slug> — the online booking page for a website Baba built. The website's "Book" buttons link here
 * (the __BABA_BOOKING_URL__ placeholder, filled in when the site is published). Plain HTML pages, no app shell
 * and no sign-in; everything happens in src/lib/bookings/public-pages.ts.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return bookingPageGet(request, slug);
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return bookingPagePost(request, slug);
}
