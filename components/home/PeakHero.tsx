"use client";

import Link from "next/link";
import { navLinks } from "@/components/layout/Header";
import type { Quotable } from "@/lib/quotable";

interface PeakHeroProps {
  /** Live resort count from the data layer — keeps the eyebrow honest as coverage grows. */
  resortCount?: number;
  /** Dated, source-labelled freshness sentence from lib/quotable.ts; server-computed, rendered as plain text. */
  freshness?: Pick<Quotable, "segments"> | null;
}

export function PeakHero({ resortCount, freshness }: PeakHeroProps) {
  const countLabel =
    typeof resortCount === "number" && resortCount > 0
      ? `${resortCount} Resorts`
      : "Both Hemispheres";

  return (
    <div className="pc-topo relative py-3 sm:py-6 md:py-0 md:h-[100svh] w-full overflow-hidden">
      {/* Subtle warmth radials layered over topo */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0 bg-[radial-gradient(1200px_600px_at_10%_-10%,rgba(217,85,47,0.10),transparent_60%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(900px_500px_at_110%_10%,rgba(60,90,58,0.12),transparent_60%)]" />
      </div>

      {/* Overlay navigation — cream text on topo, logo italic. It repeats the
          Header's links on purpose (the poster shows before the sticky header
          scrolls in), so each of the two navs carries its own label. */}
      <nav aria-label="Page top navigation" className="absolute top-0 left-0 right-0 z-20 px-6 md:px-8 py-5 hidden md:flex items-center justify-between">
        <Link href="/" prefetch={false} className="font-display italic font-black text-[26px] md:text-[30px] tracking-tight leading-none">
          <span className="text-ink">Peak</span>
          <span className="text-alpen">Cam</span>
        </Link>
        <div className="hidden md:flex items-center gap-2">
          {navLinks.filter(l => !l.authOnly).map(l => (
            <Link
              key={l.href}
              href={l.href}
              prefetch={false}
              className="inline-flex items-center pointer-coarse:min-h-11 text-ink/80 hover:text-ink font-semibold text-[14px] px-3 py-1.5 rounded-full hover:bg-ink/5 transition-colors"
            >
              {l.label}
            </Link>
          ))}
          <Link
            href="/auth"
            prefetch={false}
            className="ml-2 inline-flex items-center pointer-coarse:min-h-11 bg-forest text-cream-50 font-bold text-[14px] border-[1.5px] border-ink
              rounded-full px-5 py-2 shadow-stamp
              hover:-translate-x-[1px] hover:-translate-y-[1px] hover:shadow-stamp-hover
              active:translate-x-[2px] active:translate-y-[2px] active:shadow-stamp-sm
              transition-transform duration-100"
          >
            Sign In
          </Link>
        </div>
      </nav>

      {/* Content — massive Fraunces headline with italic alpen accent */}
      <div className="relative z-10 h-full flex flex-col items-center justify-center px-4 sm:px-6">
        {/* Entrances are CSS keyframes that only describe the start state
            (tailwind.config.ts), so the server HTML carries the headline, the
            subhead and the CTA at their visible resting style: nothing waits
            on hydration, and Reduce Motion skips the animation outright. */}
        <div
          className="w-full min-w-0 text-center max-w-5xl motion-safe:animate-hero-rise"
        >
          {/* Eyebrow tag */}
          <div
            className="hidden md:inline-block mb-6 px-4 py-1.5 bg-ink text-cream-50 rounded-full font-mono font-bold text-[11px] tracking-[0.16em] uppercase motion-safe:animate-hero-fade-1"
          >
            Est. 2025 · {countLabel}
          </div>

          {/* Wordmark is decorative type, not the page heading — the h1 below
              carries the actual headline for a11y/SEO. */}
          <div className="font-display font-black whitespace-nowrap text-5xl sm:text-6xl md:text-[16vw] lg:text-[13rem] xl:text-[15rem] leading-[0.88] tracking-[-0.03em] mb-2 sm:mb-4">
            <span className="text-ink">Peak</span>
            <span className="text-alpen italic font-bold">Cam</span>
          </div>

          {/* Quotable freshness line: no state, no animation, in the server HTML
              as plain text so crawlers and answer engines can lift it verbatim. */}
          {freshness && freshness.segments.length > 0 && (
            <p
              className="mx-auto mb-2 sm:mb-5 max-w-2xl text-balance text-[14px] leading-snug text-bark-dk sm:text-[15px] md:text-base"
              data-testid="home-freshness"
            >
              {freshness.segments.map((segment, index) =>
                segment.href ? (
                  <Link
                    key={index}
                    href={segment.href}
                    prefetch={false}
                    className="font-bold text-ink underline decoration-alpen/60 decoration-2 underline-offset-[3px] hover:decoration-alpen"
                  >
                    {segment.text}
                  </Link>
                ) : (
                  <span key={index}>{segment.text}</span>
                ),
              )}
            </p>
          )}

          <h1
            className="font-display italic font-bold text-xl md:text-4xl text-bark-dk mb-2 sm:mb-4 tracking-tight motion-safe:animate-hero-fade-2"
          >
            Where&rsquo;s it good?
          </h1>

          {/* On narrow phones the dated report takes this space when present. */}
          <p
            className={`${freshness?.segments.length ? "hidden sm:block" : ""} text-base md:text-lg text-bark font-medium mb-0 md:mb-12 max-w-xl mx-auto motion-safe:animate-hero-fade-3`}
          >
            Live webcams and real snow reports from the Rockies to the Andes.
            Pick a mountain before you leave.
          </p>

          {/* Let the router record this fragment jump. A browser-only hash
              entry has no route to restore on Back from another page. */}
          <Link
            href="#conditions"
            prefetch={false}
            className="hidden md:inline-flex items-center gap-2 px-7 py-3.5 bg-alpen-dk text-cream-50 border-[1.5px] border-ink
              rounded-full shadow-stamp font-bold text-[15px] tracking-wide
              hover:-translate-x-[1px] hover:-translate-y-[1px] hover:shadow-stamp-hover
              active:translate-x-[2px] active:translate-y-[2px] active:shadow-stamp-sm
              transition-transform duration-100 motion-safe:animate-hero-cta"
          >
            See conditions &rarr;
          </Link>
        </div>
      </div>

      {/* Scroll indicator: decorative, and still under Reduce Motion */}
      <div
        aria-hidden="true"
        className="hidden md:block absolute bottom-8 left-1/2 -translate-x-1/2 text-bark motion-safe:animate-nudge-down"
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        >
          <path d="M12 5v14M19 12l-7 7-7-7" />
        </svg>
      </div>
    </div>
  );
}
