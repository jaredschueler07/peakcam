import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        // Fraunces for display headings/stats
        display: ["var(--font-fraunces)", "Recoleta", "Georgia", "serif"],
        heading: ["var(--font-fraunces)", "Recoleta", "Georgia", "serif"],
        // DM Sans body text
        sans:    ["var(--font-dm-sans)", "ui-sans-serif", "system-ui", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
        // JetBrains Mono readouts
        mono:    ["var(--font-jetbrains)", '"JetBrains Mono"', "ui-monospace", "Menlo", "monospace"],
      },
      colors: {
        // ── PeakCam earth + snow palette ──
        // Paper / cream
        cream: {
          50:      "#faf4e6",
          DEFAULT: "#f1e7cf",
          dk:      "#e3d5b2",
        },

        // Bark (browns)
        // `bark` (DEFAULT) is the muted secondary-text colour and must stay in
        // sync with --pc-bark in app/globals.css. Darkened from #7a5a3a so
        // 10–11px labels clear WCAG AA on every cream surface (6.84:1 on cream,
        // 5.78:1 on cream-dk). It is a light-surface token — on ink use bark-50.
        bark: {
          50:      "#b59b74",
          DEFAULT: "#63482d",
          dk:      "#4a3620",
        },

        // Ink (body text, stamps)
        ink: "#2a1f14",

        // Forest (primary)
        forest: {
          50:      "#8aa37a",
          DEFAULT: "#3c5a3a",
          dk:      "#1f3322",
        },

        // Sky / snow
        sky: {
          DEFAULT: "#c9d9d6",
          dk:      "#6c8a88",
        },
        snow: "#ffffff",

        // Alpenglow (persimmon accent)
        // `alpen-50` is the on-ink tint, in sync with --pc-alpen-50: small
        // alpen text on ink is 4.06:1, this is 4.70:1. Ink surfaces only; on
        // cream it is 2.79:1.
        alpen: {
          50:      "#e2643f",
          DEFAULT: "#d9552f",
          dk:      "#a93f20",
        },
        // `mustard` is a fill colour (1.74:1 on cream). `mustard-dk` is the
        // text-safe amber for readouts on paper (5.00:1 on cream).
        mustard: {
          DEFAULT: "#e2a740",
          dk:      "#7d5c12",
        },

        // ── Back-compat alias for alpenglow ──
        alpenglow: {
          DEFAULT: "#d9552f",
          dim:     "rgba(217, 85, 47, 0.15)",
        },

        // ── Condition semantics ──
        // `good` must stay in sync with --pc-good in app/globals.css and the
        // map literals (MapView, MapLegend, lib/map-utils). Darkened from
        // #6d8a4a so the cream-50 chip text clears WCAG AA (4.73:1, was 3.56:1).
        great:  "#3c5a3a",   // forest
        good:   "#5a753c",   // moss
        fair:   "#e2a740",   // mustard
        poor:   "#a93f20",   // alpen-dk
        powder: "#3c5a3a",   // alias for condition 'great'

        // ── Semantic ──
        success: "#3c5a3a",
        warning: "#e2a740",
        danger:  "#a93f20",
      },
      borderRadius: {
        sm:      "4px",
        DEFAULT: "10px",
        md:      "10px",
        lg:      "18px",
        xl:      "18px",
        pill:    "999px",
      },
      transitionDuration: {
        fast: "100ms",
        base: "220ms",
        slow: "300ms",
      },
      boxShadow: {
        // Signature stamp shadows
        stamp:       "3px 3px 0 #2a1f14",
        "stamp-sm":  "2px 2px 0 #2a1f14",
        "stamp-lg":  "6px 6px 0 #2a1f14",
        "stamp-hover": "4px 4px 0 #2a1f14",
        "stamp-alpen":  "3px 3px 0 #a93f20",
        "stamp-forest": "3px 3px 0 #1f3322",

        // Soft lifted
        soft:        "0 8px 24px -12px rgba(42,31,20,0.35)",
        "card-hover":"0 10px 30px -12px rgba(42,31,20,0.35)",
        "card-lift": "0 14px 40px -14px rgba(42,31,20,0.45)",

        // Glows (toned down for paper)
        "glow-ice":   "0 0 30px rgba(60, 90, 58, 0.25)",
        "glow-alpen": "0 0 24px rgba(217, 85, 47, 0.25)",
      },
      backgroundImage: {
        // Paper hero — cream + soft radial warmth
        "hero-gradient":
          "radial-gradient(1200px 600px at 10% -10%, rgba(217,85,47,.08), transparent 60%), radial-gradient(900px 500px at 110% 10%, rgba(60,90,58,.10), transparent 60%), linear-gradient(180deg, #faf4e6 0%, #f1e7cf 100%)",

        // Topo contour-line pattern
        "topo":
          "repeating-radial-gradient(ellipse 120% 80% at 50% 100%, transparent 0 22px, rgba(74,54,32,.11) 22px 23px)",

        // Paper grain noise
        "noise":
          "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .16  0 0 0 0 .12  0 0 0 0 .08  0 0 0 .18 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/></svg>\")",
      },
      keyframes: {
        shimmer: {
          "0%":   { backgroundPosition: "0% 0%" },
          "100%": { backgroundPosition: "100% 100%" },
        },
        ticker: {
          "0%":   { transform: "translateX(0)" },
          "100%": { transform: "translateX(-50%)" },
        },
        "pulse-live": {
          "0%, 100%": { opacity: "1" },
          "50%":      { opacity: "0.3" },
        },
        "slide-up": {
          "0%":   { transform: "translateY(100%)" },
          "100%": { transform: "translateY(0)" },
        },
        // Entrances describe the START state only. With `backwards` fill the
        // element is at its own (visible) style before CSS loads, without JS
        // and once the animation ends, so server HTML never ships hidden
        // content (audit #11). Use them behind `motion-safe:`.
        "hero-rise":  { from: { opacity: "0.3", transform: "translateY(20px)" } },
        "hero-fade":  { from: { opacity: "0" } },
        "hero-cta":   { from: { opacity: "0", transform: "translateY(20px)" } },
        "enter-rise": { from: { opacity: "0.3", transform: "translateY(20px)" } },
        "nudge-down": { "50%": { transform: "translateY(10px)" } },
      },
      animation: {
        "shimmer":     "shimmer 3s linear infinite",
        "ticker":      "ticker 20s linear infinite",
        "pulse-live":  "pulse-live 2s ease-in-out infinite",
        "slide-up":    "slide-up 300ms ease-out",
        // Delays live in the shorthand, so no utility-ordering dependency.
        "hero-rise":   "hero-rise 1s ease-out backwards",
        "hero-fade-1": "hero-fade 600ms ease-out 200ms backwards",
        "hero-fade-2": "hero-fade 800ms ease-out 400ms backwards",
        "hero-fade-3": "hero-fade 800ms ease-out 600ms backwards",
        "hero-cta":    "hero-cta 600ms ease-out 800ms backwards",
        "enter-rise":  "enter-rise 150ms ease-out backwards",
        "nudge-down":  "nudge-down 2s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
