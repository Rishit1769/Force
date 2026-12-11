import type { Metadata, Viewport } from "next";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./globals.css";
import { Shell } from "@/components/shell";
import { StoreProvider } from "@/components/store";
import { NetworkProvider } from "@/components/network-state";

export const metadata: Metadata = { title: "FORCE", description: "Read-only FORCE execution workstation." };
export const viewport: Viewport = { themeColor: "#151515", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <html lang="en">
      <body>
        <StoreProvider><NetworkProvider><Shell>{children}</Shell></NetworkProvider></StoreProvider>
      </body>
    </html>
  );
}
