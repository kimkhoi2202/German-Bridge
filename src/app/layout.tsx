import type { Metadata, Viewport } from "next";
import "./globals.css";
import { BottomNav } from "@/components/BottomNav";
import { BackendSettingsBridge } from "@/components/BackendSettingsBridge";
import { MotionProvider } from "@/components/MotionProvider";
import { ThemeApplier } from "@/components/ThemeApplier";
import { Providers } from "./providers";

const siteUrl = "https://germanbridge.app";
const siteName = "German Bridge";
const siteDescription =
  "Play German Bridge online with private rooms, flexible 3-12 player tables, bots, ranked results, and polished card-table scoring.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: siteName,
  title: {
    default: "German Bridge | Online Card Game for 3-12 Players",
    template: "%s | German Bridge",
  },
  description: siteDescription,
  keywords: [
    "German Bridge",
    "German Bridge online",
    "online card game",
    "bridge card game",
    "multiplayer card game",
    "private card rooms",
    "3 player card game",
    "12 player card game",
  ],
  authors: [{ name: "German Bridge" }],
  creator: "German Bridge",
  publisher: "German Bridge",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName,
    title: "German Bridge | Online Card Game for 3-12 Players",
    description: siteDescription,
    locale: "en_US",
  },
  twitter: {
    card: "summary",
    title: "German Bridge | Online Card Game for 3-12 Players",
    description: siteDescription,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any", type: "image/x-icon" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-48x48.png", sizes: "48x48", type: "image/png" },
    ],
    shortcut: [{ url: "/favicon.ico", sizes: "any", type: "image/x-icon" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#061513",
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: siteName,
  url: siteUrl,
  description: siteDescription,
  applicationCategory: "GameApplication",
  operatingSystem: "Web Browser",
  image: `${siteUrl}/icon-512.png`,
  logo: `${siteUrl}/icon-512.png`,
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="emerald" className="gb-game-viewport dark-mode">
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
        />
        <Providers>
          <MotionProvider>
            <BackendSettingsBridge />
            <ThemeApplier />
            <main className="gb-app-main">{children}</main>
            <BottomNav />
          </MotionProvider>
        </Providers>
      </body>
    </html>
  );
}
