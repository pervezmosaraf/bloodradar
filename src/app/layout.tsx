import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "BloodRadar — Emergency Blood Response Network",
  description:
    "Automated cascading geolocation emergency blood matching network with atomic response locking and 90-day cooldown verification.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.className} bg-black text-neutral-100 antialiased`}>{children}</body>
    </html>
  );
}
