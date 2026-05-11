import type { ReactNode } from "react";

export const metadata = {
  title: "Strait · Vercel",
  description: "Strait HTTPS push handler on Vercel.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
