"use client";

import { useState, useMemo, useEffect, useRef } from "react";
import { Responsive, WidthProvider } from "react-grid-layout/legacy";
import Link from "next/link";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { type WidgetConfig, type ResolvedWidget } from "@/lib/types";
import {
  BREAKPOINTS,
  COLS,
  clampRglLayout,
  colsForViewportWidth,
  mergeBreakpointLayoutChange,
  reconcileEditExitLayout,
  widgetLayoutsEqual,
  type RglLayoutItem,
} from "@/lib/dashboard-layout";
import { DashboardWidget } from "./DashboardWidget";

export {
  clampRglLayout,
  colsForViewportWidth,
  mergeBreakpointLayoutChange,
  reconcileEditExitLayout,
  widgetLayoutsEqual,
  type RglLayoutItem,
};

// Import styles (standard for react-grid-layout)
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

const ResponsiveGridLayout = WidthProvider(Responsive);
const VIEW_KEY = "peakcam:dashboard-view";
// Stable identities: both feed the sync effect's dep array, and a fresh `[]` or
// `new Map()` per render would re-run it forever.
const EMPTY_LAYOUT: WidgetConfig[] = [];
const EMPTY_RESOLVED = new Map<string, ResolvedWidget>();

interface DashboardGridProps {
  initialLayout?: WidgetConfig[];
  resolved?: Map<string, ResolvedWidget>;
  isAuthenticated?: boolean;
}

export function DashboardGrid({
  initialLayout = EMPTY_LAYOUT,
  resolved = EMPTY_RESOLVED,
  isAuthenticated = true,
}: DashboardGridProps) {
  const [layout, setLayout] = useState<WidgetConfig[]>(initialLayout);
  const [compact, setCompact] = useState(false);
  // This grid mounts after the dashboard loads. Only explicit desktop choices
  // persist. A narrow screen always shows a list without writing a preference.
  const [listView, setListView] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(VIEW_KEY) === "list";
    } catch {
      return false;
    }
  });
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const [isEditMode, setIsEditMode] = useState(false);
  const activeColsRef = useRef<number>(COLS.lg);
  const editedDuringSession = useRef(false);
  const supabase = createSupabaseBrowserClient();

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => {
      setCompact(query.matches);
      activeColsRef.current = colsForViewportWidth(window.innerWidth);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const ordered = [...layout].sort((a, b) => a.y - b.y || a.x - b.x);
  const useList = compact || listView;

  function toggleView() {
    setListView(!listView);
    try {
      window.localStorage.setItem(VIEW_KEY, listView ? "grid" : "list");
    } catch {
      // A failed preference write must not prevent layout changes.
    }
  }

  const saveLayout = (updatedWidgets: WidgetConfig[]) => {
    // Serialize writes so fast reorder taps cannot save an older order last.
    saveQueue.current = saveQueue.current.then(async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setSaveError("Sign in to save this layout."); return; }
      const { error } = await supabase.from("dashboard_layouts").upsert({
        user_id: user.id, config: { widgets: updatedWidgets }, updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      setSaveError(error ? "Couldn’t save your layout. Please try another change." : null);
    }).catch(() => setSaveError("Couldn’t save your layout. Check your connection and try again."));
  };

  const move = (id: string, step: number) => {
    const from = ordered.findIndex(widget => widget.id === id), to = from + step;
    if (to < 0 || to >= ordered.length) return;
    const next = [...ordered];
    [next[from], next[to]] = [next[to], next[from]];
    let y = 0;
    const placed = next.map(widget => { const result = { ...widget, x: 0, y }; y += widget.h; return result; });
    editedDuringSession.current = true;
    setLayout(placed);
    saveLayout(placed);
  };

  const appliedLayout = useRef(initialLayout);
  // refresh() replaces initialLayout; skip during edit so in-progress drags are not clobbered.
  useEffect(() => {
    if (isEditMode || appliedLayout.current === initialLayout) return;
    appliedLayout.current = initialLayout;
    const next = reconcileEditExitLayout(layout, initialLayout, editedDuringSession.current);
    editedDuringSession.current = false;
    setLayout(next);
  }, [initialLayout, isEditMode, layout]);

  // Map our WidgetConfig to RGL Layout format across all breakpoints
  const rglLayouts = useMemo(() => {
    const lg: RglLayoutItem[] = layout.map(w => ({
      i: w.id,
      x: w.x,
      y: w.y,
      w: w.w,
      h: w.h,
    }));
    return {
      lg,
      md: clampRglLayout(lg, COLS.md),
      sm: clampRglLayout(lg, COLS.sm),
      xs: clampRglLayout(lg, COLS.xs),
      xxs: clampRglLayout(lg, COLS.xxs),
    };
  }, [layout]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const onLayoutChange = (currentLayout: any) => {
    // Only update if we're in edit mode to prevent accidental shifts during load
    if (!isEditMode) return;
    const updatedWidgets = mergeBreakpointLayoutChange(
      layout,
      currentLayout as RglLayoutItem[],
      activeColsRef.current,
    );
    if (widgetLayoutsEqual(layout, updatedWidgets)) return;

    editedDuringSession.current = true;
    setLayout(updatedWidgets);
    saveLayout(updatedWidgets);
  };

  const toggleEditMode = () => {
    setIsEditMode((wasEditing) => {
      if (!wasEditing) editedDuringSession.current = false;
      return !wasEditing;
    });
  };

  return (
    <div className="relative min-h-[600px] w-full">
      {isAuthenticated && layout.length > 0 && (
        <div className="sticky top-[64px] z-30 -mx-2 px-2 py-2 mb-3 bg-cream/95 backdrop-blur-sm flex flex-wrap justify-end gap-2">
          <span id="dashboard-current-view" hidden>
            {listView ? "Currently showing the list." : "Currently showing the grid."}
          </span>
          {!compact && (
            <button
              className="min-h-11 rounded-full border-[1.5px] border-ink bg-cream-50 text-ink px-4 text-sm font-bold shadow-stamp-sm hover:shadow-stamp transition-shadow"
              aria-describedby="dashboard-current-view"
              onClick={toggleView}
            >
              {listView ? "Grid layout" : "List layout"}
            </button>
          )}
          <button
            onClick={toggleEditMode}
            className={`px-4 py-2 min-h-11 rounded-full text-[13px] font-semibold border-[1.5px] transition-[transform,box-shadow] duration-100 ${
              isEditMode
                ? "bg-alpen-dk text-cream-50 border-ink shadow-stamp hover:shadow-stamp-hover"
                : "bg-cream-50 text-ink border-ink shadow-stamp-sm hover:shadow-stamp"
            }`}
          >
            {isEditMode ? "Finish editing" : "Customize layout"}
          </button>
        </div>
      )}

      {saveError && <p role="alert" className="mb-4 text-sm text-poor">{saveError}</p>}
      {useList ? <div className="space-y-4">{ordered.map((widget, index) => <section key={widget.id} className="overflow-hidden rounded-[18px] border border-ink bg-cream-50 shadow-stamp-sm">
        {isEditMode && <div className="flex items-center gap-2 border-b border-ink/20 p-3">
          <span className="mr-auto text-sm font-bold">Position {index + 1}</span>
          <button className="min-h-11 rounded-full border border-ink px-3 text-sm disabled:opacity-40" disabled={index === 0} onClick={() => move(widget.id, -1)}>Move up</button>
          <button className="min-h-11 rounded-full border border-ink px-3 text-sm disabled:opacity-40" disabled={index === ordered.length - 1} onClick={() => move(widget.id, 1)}>Move down</button>
        </div>}
        <div className="h-72" inert={isEditMode || undefined}><DashboardWidget widget={widget} resolved={resolved.get(widget.id)} isListView /></div>
      </section>)}</div> : <ResponsiveGridLayout
        className="layout"
        layouts={rglLayouts}
        breakpoints={BREAKPOINTS}
        cols={COLS}
        rowHeight={100}
        isDraggable={isEditMode}
        isResizable={isEditMode}
        onBreakpointChange={(_bp, cols) => {
          activeColsRef.current = cols;
        }}
        onLayoutChange={onLayoutChange}
        draggableHandle=".drag-handle"
      >
        {layout.map((widget) => (
          <div
            key={widget.id}
            className="bg-cream-50 border-[1.5px] border-ink rounded-[18px] overflow-hidden group shadow-stamp"
          >
            {/* Always visible in edit mode — hover-reveal left touch users with no way to drag */}
            {isEditMode && (
              <div className="drag-handle absolute top-2 left-2 z-30 p-1 pointer-coarse:p-2.5 bg-ink/80 text-cream-50 rounded cursor-move transition-opacity">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/></svg>
              </div>
            )}

            {/* inert while editing: the body is a link, and a drag or a stray
                Tab+Enter must not navigate away mid-layout-change. */}
            <div className="w-full h-full" inert={isEditMode || undefined}>
              <DashboardWidget widget={widget} resolved={resolved.get(widget.id)} />
            </div>
          </div>
        ))}
      </ResponsiveGridLayout>}

      {layout.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 px-4 border-[1.5px] border-dashed border-bark rounded-[18px] bg-cream-50/50 text-center">
          <p className="font-display font-black text-ink text-2xl mb-2">
            Your dashboard is <em className="italic text-alpen">empty</em>.
          </p>
          <p className="text-bark text-sm max-w-xs text-center">
            {isAuthenticated
              ? "Tap the heart on a resort card or the star on a camera to add it here."
              : "Sign in to load your saved mountains and cameras, or tap the heart on any resort to start your dashboard."}
          </p>
          {!isAuthenticated && (
            <Link
              href="/auth?next=%2Fdashboard"
              className="mt-5 inline-flex items-center justify-center min-h-11 px-5 py-2.5 rounded-full bg-alpen-dk text-cream-50 font-semibold text-sm border-[1.5px] border-ink shadow-stamp-sm hover:shadow-stamp transition-shadow"
            >
              Sign in to My Peak →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
