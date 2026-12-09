// The one place the unit tests reach into Next's internals for a router.
//
// A client component that calls useRouter() or usePathname() needs the App
// Router's contexts around it, and Next exports neither of them: a static
// render in a test has to take them from next/dist. With that import and the
// stub router kept here, a Next upgrade that moves or reshapes those modules is
// fixed in this file, not in every test that renders a page component
// (tests/render-with-router.test.ts keeps it that way).
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

/** A router whose every method does nothing: a static render never navigates. */
const STUB_ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

/**
 * The static markup of `element` as a client component renders on the server:
 * inside a router. Pass `pathname` for a component that reads usePathname()
 * (the header marks the current page's link with it).
 */
export function renderWithRouter(element: ReactElement, { pathname }: { pathname?: string } = {}): string {
  const page = pathname === undefined ? element : <PathnameContext.Provider value={pathname}>{element}</PathnameContext.Provider>;
  return renderToStaticMarkup(<AppRouterContext.Provider value={STUB_ROUTER}>{page}</AppRouterContext.Provider>);
}
