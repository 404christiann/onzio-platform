import type { Metadata, Viewport } from "next";
import {
  Geist,
  Geist_Mono,
  Montserrat,
  Inter,
  DM_Sans,
} from "next/font/google";
import Script from "next/script";
import { ClubBrandingProvider } from "@/components/ClubBrandingProvider";
import "flag-icons/css/flag-icons.min.css";
import "@/styles/globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

// DCFC-D110's "montserrat-inter-dmsans" font pack was registered for
// `academy@1` at the presentation-document/schema layer only -- nothing ever
// loaded these fonts or applied them to rendered output, so every academy@1
// tenant (Diverse City FC) silently rendered in Geist instead. These variables
// are loaded globally (self-hosted by next/font, no runtime network fetch);
// academy@1 consumes them under `[data-font-pack="academy"]`. Editorial@1
// intentionally stays on the mockup's Geist Sans / Geist Mono pairing.
//
// Every font in this file uses `preload: false`. The root layout wraps every
// route, and most routes never render these families (Rose City paints in its
// cinematic fonts), so preloading them here downloads all five on every page.
// The variables stay on <html>; the browser fetches a file only when a scope
// actually uses it. tests/architecture/root-font-preloads.test.ts enforces this.
const academyHeading = Montserrat({
  variable: "--font-academy-heading",
  subsets: ["latin"],
  preload: false,
});

const academyBody = Inter({
  variable: "--font-academy-body",
  subsets: ["latin"],
  preload: false,
});

const academyNav = DM_Sans({
  variable: "--font-academy-nav",
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  title: "Onzio Platform",
  description:
    "Onzio-powered club websites, content management, and public soccer experiences.",
  icons: {
    icon: "/club-logo",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${academyHeading.variable} ${academyBody.variable} ${academyNav.variable}`}
    >
      <body>
        <ClubBrandingProvider>{children}</ClubBrandingProvider>
        {process.env.NODE_ENV === "production" && (
          <Script defer src="/_vercel/insights/script.js" />
        )}
      </body>
    </html>
  );
}
