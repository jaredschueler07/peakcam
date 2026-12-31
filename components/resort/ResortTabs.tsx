import Link from "next/link";
import { RESORT_TABS, resortTabPath, type ResortTabKey } from "@/lib/resort-pages";

/**
 * Keep the current page and all its siblings in view, even on a small
 * phone or without JavaScript. Real links keep native history behavior.
 */
export function ResortTabs({ slug, active }: { slug: string; active: ResortTabKey }) {
  return (
    <nav aria-label="Resort pages" className="border-b-[1.5px] border-ink bg-cream-50">
      <ul className="mx-auto grid max-w-5xl grid-cols-6 gap-x-1 px-2 min-[34rem]:flex min-[34rem]:flex-wrap min-[34rem]:px-4 md:px-8" role="list">
        {RESORT_TABS.map((tab, index) => {
          const current = tab.key === active;
          return (
            <li key={tab.key} className={index < 3 ? "col-span-2" : "col-span-3"}>
              <Link
                href={resortTabPath(slug, tab.key)}
                prefetch={false}
                aria-current={current ? "page" : undefined}
                className={`flex h-full min-h-11 items-center justify-center border-b-[3px] px-1 py-2 text-center text-xs font-bold uppercase leading-tight tracking-[0.04em] [overflow-wrap:anywhere] transition-colors min-[34rem]:px-2 md:px-3 md:text-sm md:tracking-[0.12em] ${
                  current ? "border-alpen text-ink" : "border-transparent text-bark hover:border-bark/60 hover:text-ink"
                }`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
