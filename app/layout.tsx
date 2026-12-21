import type { Metadata } from "next";
import { PwaRegistration } from "@/components/pwa-registration";
import "./globals.css";
import "./offline.css";

export const metadata: Metadata = {
  title: "ATIS Web",
  description: "AL-KHALIDIYA TECHNICAL ISLAMIC SCHOOL management platform",
  applicationName: "ATIS",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/atis-pwa-icon.svg",
    apple: "/atis-pwa-icon.svg",
  },
  appleWebApp: {
    capable: true,
    title: "ATIS",
    statusBarStyle: "default",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <PwaRegistration />
        {children}
      </body>
    </html>
  );
}
