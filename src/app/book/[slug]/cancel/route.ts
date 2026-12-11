import { cancelPageGet, cancelPagePost } from "@/lib/bookings/public-pages";

/**
 * /book/<slug>/cancel?token=… — the cancel link in a customer's confirmation email. Opening it only asks; the
 * booking is cancelled when they press the button (a POST), so email scanners that open links cancel nothing.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return cancelPageGet(request, slug);
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return cancelPagePost(request, slug);
}
