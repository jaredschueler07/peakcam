"use client";

import { useState, useEffect } from "react";
import {
  CloudSnow,
  CheckCircle2,
  IceCream,
  Activity,
  Sun,
  CloudFog,
  EyeOff, 
  Wind, 
  WindArrowDown, 
  Tornado, 
  Navigation,
  Check,
  Mountain,
  Zap,
  Split
} from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { AuthModal } from "@/components/auth/AuthModal";
import type { User } from "@supabase/supabase-js";
import type { UserSnowQuality, UserVisibility, UserWind, UserTrailConditions } from "@/lib/types";

// ── Option definitions ───────────────────────────────────────

const snowOptions: { value: UserSnowQuality; label: string; icon: any }[] = [
  { value: "powder",  label: "Powder",  icon: CloudSnow },
  { value: "packed",  label: "Packed",  icon: CheckCircle2 },
  { value: "crud",    label: "Crud",    icon: Activity },
  { value: "ice",     label: "Ice",     icon: IceCream },
  { value: "spring",  label: "Spring",  icon: Sun },
];

const visibilityOptions: { value: UserVisibility; label: string; icon: any }[] = [
  { value: "clear",     label: "Clear",     icon: Sun },
  { value: "foggy",     label: "Foggy",     icon: CloudFog },
  { value: "whiteout",  label: "Whiteout",  icon: EyeOff },
];

const windOptions: { value: UserWind; label: string; icon: any }[] = [
  { value: "calm",    label: "Calm",    icon: Navigation },
  { value: "breezy",  label: "Breezy",  icon: Wind },
  { value: "gusty",   label: "Gusty",   icon: WindArrowDown },
  { value: "high",    label: "High",    icon: Tornado },
];

const trailOptions: { value: UserTrailConditions; label: string; icon: any }[] = [
  { value: "groomed",    label: "Groomed",    icon: Check },
  { value: "ungroomed",  label: "Ungroomed",  icon: Mountain },
  { value: "moguls",     label: "Moguls",     icon: Zap },
  { value: "variable",   label: "Variable",   icon: Split },
];

// ── Sub-components ───────────────────────────────────────────

function OptionRow<T extends string>({
  label,
  options,
  selected,
  onSelect,
}: {
  label: string;
  options: { value: T; label: string; icon: any }[];
  selected: T | null;
  onSelect: (v: T) => void;
}) {
  // The caption names the chip group and aria-pressed carries the selection,
  // which was colour-only before. The id is fixed, not useId(): the resort
  // page loads this form with next/dynamic, where the server and the browser
  // generate different ids.
  const labelId = `rider-report-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <div className="mb-3">
      <p id={labelId} className="text-bark text-xs font-medium mb-2">{label}</p>
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
        {options.map((opt) => {
          const Icon = opt.icon;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={selected === opt.value}
              onClick={() => onSelect(selected === opt.value ? (null as unknown as T) : opt.value)}
              className={`
                inline-flex items-center gap-2 rounded-full px-4 py-2.5 min-h-[44px]
                text-sm font-semibold border cursor-pointer select-none
                transition-all duration-[220ms] whitespace-nowrap
                ${selected === opt.value
                  ? "border-forest/40 bg-forest/10 text-forest"
                  : "border-ink/20 bg-cream-dk text-bark hover:border-ink/40 hover:text-ink"}
              `}
            >
              <Icon size={16} />
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Main component ───────────────────────────────────────────

interface Props {
  resortId: string;
  resortSlug: string;
  onSubmitted?: () => void;
}

export function UserConditionsForm({ resortId, resortSlug, onSubmitted }: Props) {
  const [user, setUser] = useState<User | null>(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const [snow, setSnow] = useState<UserSnowQuality | null>(null);
  const [visibility, setVisibility] = useState<UserVisibility | null>(null);
  const [wind, setWind] = useState<UserWind | null>(null);
  const [trail, setTrail] = useState<UserTrailConditions | null>(null);
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load auth state
  useEffect(() => {
    const supabase = createSupabaseBrowserClient();

    supabase.auth.getUser().then(({ data }) => {
      setUser(data.user ?? null);
      setLoadingUser(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setLoadingUser(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  async function handleSignOut() {
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!snow || !visibility || !wind || !trail) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/user-conditions/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resort_id: resortId,
          snow_quality: snow,
          visibility,
          wind,
          trail_conditions: trail,
          notes: notes.trim() || null,
        }),
      });

      if (res.status === 401) {
        setShowAuthModal(true);
        return;
      }
      if (res.status === 429) {
        setError("You already submitted a report here recently. Try again in an hour.");
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Something went wrong. Try again.");
        return;
      }

      setSubmitted(true);
      onSubmitted?.();
    } catch {
      setError("Network error. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const isReady = snow !== null && visibility !== null && wind !== null && trail !== null;

  return (
    <>
      {showAuthModal && (
        <AuthModal
          onClose={() => setShowAuthModal(false)}
          redirectTo={`/resorts/${resortSlug}`}
        />
      )}

      <div className="bg-cream-50 border border-ink/20 rounded-xl p-5">
        {/* Header */}
        <div className="flex items-center justify-between mb-1">
          <h3 className="font-heading text-lg font-semibold uppercase tracking-wider text-ink">
            Detailed Conditions Report
          </h3>
          {!loadingUser && user && (
            <div className="flex items-center gap-2">
              <span className="text-bark text-[11px] truncate max-w-[140px]">{user.email}</span>
              <button
                onClick={handleSignOut}
                className="text-bark hover:text-ink text-[11px] transition-colors underline"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
        {!loadingUser && !user && (
          <p className="text-bark text-xs mb-4">Sign in for a full report with visibility, wind, and trail conditions.</p>
        )}

        {submitted ? (
          // Success
          <div className="flex items-center gap-2 bg-forest/10 border border-forest/25 rounded-lg px-4 py-3">
            <span className="w-2 h-2 rounded-full bg-forest flex-shrink-0" />
            <span className="text-forest text-sm font-medium">Thanks! Your report has been submitted.</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-0">
            <OptionRow label="Snow Quality" options={snowOptions} selected={snow} onSelect={(v) => setSnow(v as UserSnowQuality | null)} />
            <OptionRow label="Visibility" options={visibilityOptions} selected={visibility} onSelect={(v) => setVisibility(v as UserVisibility | null)} />
            <OptionRow label="Wind" options={windOptions} selected={wind} onSelect={(v) => setWind(v as UserWind | null)} />
            <OptionRow label="Trail Conditions" options={trailOptions} selected={trail} onSelect={(v) => setTrail(v as UserTrailConditions | null)} />

            {/* Notes */}
            <div className="mb-4 mt-1">
              {/* A real label: the placeholder alone gave the field no name. The
                  hint is full-strength bark; at 75 % it was under 4.5:1. */}
              <label htmlFor="rider-report-notes" className="block text-bark text-xs font-medium mb-2">Notes (optional)</label>
              <textarea
                id="rider-report-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value.slice(0, 500))}
                placeholder="Anything else riders should know? (e.g. grooming quality, hazards, lift lines)"
                rows={2}
                className="w-full bg-cream border border-ink/25 rounded-lg
                  px-3 py-2.5 text-[16px] md:text-sm text-ink placeholder:text-bark
                  outline-none resize-none transition-all duration-[220ms]
                  focus:border-forest focus:bg-snow"
              />
              {notes.length > 400 && (
                <p className="text-bark text-[11px] mt-1 text-right">{500 - notes.length} chars left</p>
              )}
            </div>

            {error && (
              <p className="text-alpen-dk text-xs font-medium mb-3">{error}</p>
            )}

            {/* CTA — prompts auth if not signed in */}
            {!loadingUser && !user ? (
              <button
                type="button"
                onClick={event => { event.currentTarget.focus(); setShowAuthModal(true); }}
                className="w-full rounded-lg px-4 py-3 min-h-[44px] text-sm font-semibold
                  bg-forest/10 border border-forest/35 text-forest hover:bg-forest/20 cursor-pointer
                  transition-all duration-[220ms]"
              >
                Sign in to Submit Report
              </button>
            ) : (
              <button
                type="submit"
                disabled={!isReady || submitting}
                className={`
                  w-full rounded-lg px-4 py-3 min-h-[44px] text-sm font-semibold
                  border transition-all duration-[220ms]
                  ${isReady && !submitting
                    ? "bg-forest/10 border-forest/35 text-forest hover:bg-forest/20 cursor-pointer"
                    : "bg-cream-dk border-ink/20 text-bark cursor-not-allowed"}
                `}
              >
                {submitting ? "Submitting…" : "Submit Report"}
              </button>
            )}
          </form>
        )}
      </div>
    </>
  );
}
