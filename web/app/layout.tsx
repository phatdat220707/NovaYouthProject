import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BinCheck HK — Find cigarette-disposal facilities",
  description: "Find checked cigarette-disposal facilities in Hong Kong, inspect photographic evidence and contribute dated observations.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
