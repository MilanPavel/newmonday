import { useCallback, useEffect, useState } from "react";
import "./sources.css";
import { SourcesTable } from "./admin-sources.tsx";
import { CompaniesPage } from "./admin-companies.tsx";
import { CompaniesTab } from "./sources-lists.tsx";
import { PlacesTab as AddressesTab } from "./places-tab.tsx";
import { hashOf, parseRoute, SECTIONS, sectionOfTab, TABS, type SourcesRoute, type TabKey } from "./sources-route.ts";
import { TipLayer } from "./sources-ui.tsx";

/** The screen's place, kept in the hash: the tab, an open feed or site, and the search. */
function useSourcesRoute(): [SourcesRoute, (next: Partial<SourcesRoute>, replace?: boolean) => void] {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const route = parseRoute(hash);
  const go = useCallback((next: Partial<SourcesRoute>, replace = false) => {
    const to = hashOf({ ...parseRoute(window.location.hash), ...next });
    if (replace) {
      window.history.replaceState(null, "", to);
      setHash(to);
    } else window.location.hash = to;
  }, []);
  return [route, go];
}

/** The pages of Admin that are tables: Sources (one table), and Companies (the directory, the followed companies, their places). */
export function SourcesScreen() {
  const [route, go] = useSourcesRoute();
  const section = sectionOfTab(route.tab);
  const shown = (SECTIONS[section].tabs as readonly TabKey[]).map((k) => TABS.find((t) => t.key === k)!);
  const tabHref = (tab: TabKey) => hashOf({ ...route, tab, id: null, q: "" });
  return (
    <TipLayer>
      {shown.length > 1 ? (
        <nav className="subtabs" aria-label={`${SECTIONS[section].label} sections`}>
          {shown.map((t) => (
            <a key={t.key} href={tabHref(t.key)} className={route.tab === t.key ? "on" : undefined} aria-current={route.tab === t.key ? "true" : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      ) : null}
      <div className="src-body" data-tab={route.tab}>
        {route.tab === "feeds" ? (
          <SourcesTable selected={route.id} hrefOf={(id) => hashOf({ ...route, tab: "feeds", id })} onOpen={(id) => go({ tab: "feeds", id })} onClose={() => go({ id: null })} />
        ) : route.tab === "companies" ? (
          <CompaniesPage initialQ={route.q} />
        ) : route.tab === "followed" ? (
          <CompaniesTab scope={route.scope} q={route.q} setQ={(q) => go({ q }, true)} />
        ) : (
          <AddressesTab />
        )}
      </div>
    </TipLayer>
  );
}
