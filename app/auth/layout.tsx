import type { Metadata } from "next";
import type { ReactNode } from "react";

// app/auth/page.tsx is a "use client" component and can't export metadata
// itself — this layout is the only place to attach it. Sign-in/sign-up
// forms shouldn't be indexed. Without a title here the tab read as the
// homepage's; /auth/update-password sets its own.
export const metadata: Metadata = {
  title: "Sign in or create an account",
  robots: { index: false, follow: false },
};

export default function AuthLayout({ children }: { children: ReactNode }) {
  return children;
}
