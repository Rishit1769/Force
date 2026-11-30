import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Shell } from "@/components/shell";
import { StreamProvider } from "@/components/stream-provider";

export const metadata: Metadata = {
  title: { default: "FORCE dashboard", template: "%s · FORCE" },
  description: "Read-only FORCE operations dashboard.",
};

export const viewport: Viewport = {
  themeColor: "#090d1d",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <html lang="en">
      <body>
        <StreamProvider>
          <Shell>{children}</Shell>
        </StreamProvider>
      </body>
    </html>
  );
}
