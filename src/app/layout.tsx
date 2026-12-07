import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { LaunchScreen } from "@/components/layout/launch-screen";
import { siteConfig } from "@/config/site";
import { appleStartupImages } from "@/config/splash";
import { serverOrigin } from "@/lib/origin";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: `${siteConfig.name} — ${siteConfig.tagline}`,
    template: `%s · ${siteConfig.name}`,
  },
  description: siteConfig.description,
  // Full addresses in share previews and canonical links (NEXT_PUBLIC_SITE_URL)
  metadataBase: new URL(serverOrigin()),
  openGraph: {
    type: "website",
    siteName: siteConfig.name,
    title: `${siteConfig.name} — ${siteConfig.tagline}`,
    description: siteConfig.description,
    images: [{ url: "/icons/icon-512.png", width: 512, height: 512, alt: siteConfig.name }],
  },
  twitter: { card: "summary", title: `${siteConfig.name} — ${siteConfig.tagline}`, description: siteConfig.description },
  applicationName: siteConfig.name,
  // Added to the Home Screen on iPhone / iPad: opens full screen like an app
  appleWebApp: { capable: true, title: siteConfig.name, statusBarStyle: "black", startupImage: appleStartupImages },
  icons: { apple: "/icons/apple-touch-icon.png" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#0a0a0b",
  colorScheme: "dark",
  // Use the whole screen around the notch / home bar (pages add the safe-area padding)
  viewportFit: "cover",
  // The on-screen keyboard shrinks the page instead of covering the message box
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-background font-sans text-foreground" suppressHydrationWarning>
        <LaunchScreen />
        {children}
      </body>
    </html>
  );
}
