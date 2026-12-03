import { useCallback, useEffect, useState } from "react";
import "./sources.css";
import { getFeeds, getOverview, getPlaces, getSites, SCOPE_KEYS, type McpView, type Overview, type Scope } from "./sources-api.ts";
import { FeedsTab, SitesTab } from "./sources-feeds.tsx";
import { CompaniesTab, PlacesTab, PostingsTab, type PostingFilter } from "./sources-lists.tsx";
import { PlacesTab as AddressesTab } from "./places-tab.tsx";
import { RunTab } from "./sources-run.tsx";
import { OverviewTab } from "./sources-overview.tsx";
import { hashOf, parseRoute, SECTIONS, sectionOfTab, TABS, type SourcesRoute, type TabKey } from "./sources-route.ts";
import { Empty, Failed, fmt, readWords, scopeLabel, Skeleton, TipLayer, useLoad } from "./sources-ui.tsx";

/** The screen's place, kept in the hash: the tab, an open feed or posting, the scope and the filters. */
function useSourcesRoute(): [SourcesRoute, (next: Partial<SourcesRoute>, replace?: boolean) => void] {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const route = parseRoute(hash);
  const go = useCallback(
    (next: Partial<SourcesRoute>, replace = false) => {
      const to = hashOf({ ...parseRoute(window.location.hash), ...next });
      if (replace) {
        window.history.replaceState(null, "", to);
        setHash(to);
      } else window.location.hash = to;
    },
    [],
  );
  return [route, go];
}

const NO_FILTERS = { q: "", feed: "", cls: "", place: "" };

export function SourcesScreen() {
  const [route, go] = useSourcesRoute();
  const ov = useLoad(() => getOverview(route.scope), `ov|${route.scope}`);
  const places = useLoad(() => getPlaces(1), "places-count");
  const data = ov.data;
  const scope: Scope | null = route.scope ?? data?.scope ?? null;
  const cc = data?.home.cc ?? "";
  const section = sectionOfTab(route.tab);
  const shown = (SECTIONS[section].tabs as readonly TabKey[]).map((k) => TABS.find((t) => t.key === k)!);
  const tabHref = (tab: TabKey) => hashOf({ ...route, tab, id: null, ...NO_FILTERS });

  const inScope = data?.funnel.find((s) => s.key === "inArea")?.n;
  const counts: Partial<Record<TabKey, string>> = {};
  if (data) {
    counts.feeds = fmt(data.header.feeds);
    counts.sites = fmt(data.mcp.sites.length);
    counts.companies = fmt(data.header.followed);
    if (inScope !== undefined) counts.postings = fmt(inScope);
  }
  if (places.data) counts.places = fmt(places.data.unread.postings);

  return (
    <TipLayer>
      <Sub data={data} error={ov.error} />
      {route.tab === "run" ? null : <div className="src-scope seg" role="group" aria-label="Scope: which postings count">
        {SCOPE_KEYS.map((k) => (
          <button key={k} type="button" className={k === scope ? "on" : undefined} aria-pressed={k === scope} onClick={() => go({ scope: k }, true)}>
            {data || k !== "country" ? scopeLabel(k, cc) : "my country"}
          </button>
        ))}
      </div>}
      {shown.length > 1 ? <nav className="subtabs" aria-label={`${SECTIONS[section].label} sections`}>
        {shown.map((t) => (
          <a key={t.key} href={tabHref(t.key)} className={route.tab === t.key ? "on" : undefined} aria-current={route.tab === t.key ? "true" : undefined}>
            {t.label}
            {counts[t.key] ? <small>{counts[t.key]}</small> : null}
          </a>
        ))}
      </nav> : null}
      <div className="src-body" data-tab={route.tab}>
        {route.tab === "run" ? (
          <RunTab runId={route.id ? Number(route.id) : null} hrefOfRun={(id) => hashOf({ ...route, tab: "run", id: id === null ? null : String(id), ...NO_FILTERS })} />
        ) : route.tab === "addresses" ? (
          <AddressesTab />
        ) : route.tab === "overview" ? (
          ov.error && !data ? (
            <Failed what="The overview" error={ov.error} onRetry={ov.reload} />
          ) : !data || !scope ? (
            <Skeleton rows={9} label="Reading the overview" />
          ) : (
            <OverviewTab data={data} scope={scope} openFeed={(f) => hashOf({ ...route, tab: "feeds", id: f, ...NO_FILTERS })} />
          )
        ) : route.tab === "feeds" ? (
          <Feeds route={route} go={go} cc={cc} href={(f) => hashOf({ ...route, tab: "feeds", id: f, ...NO_FILTERS })} />
        ) : route.tab === "sites" ? (
          <Sites seed={data?.mcp ?? null} />
        ) : route.tab === "companies" ? (
          <CompaniesTab scope={route.scope} q={route.q} setQ={(q) => go({ q }, true)} />
        ) : route.tab === "postings" ? (
          <PostingsTab
            scope={route.scope}
            cc={cc}
            scopeName={scope ? scopeLabel(scope, cc) : "this scope"}
            feeds={data?.feeds ?? []}
            filter={{ q: route.q, feed: route.feed, cls: route.cls, place: route.place }}
            setFilter={(f: PostingFilter) => go({ q: f.q, feed: f.feed, cls: f.cls, place: f.place }, true)}
            selected={route.id ? Number(route.id) : null}
            hrefOf={(id) => hashOf({ ...route, tab: "postings", id: String(id) })}
            onOpen={(id) => go({ tab: "postings", id: String(id) })}
            onClose={() => go({ id: null })}
          />
        ) : (
          <PlacesTab hrefOfPlace={(text) => hashOf({ ...route, tab: "postings", id: null, scope: "anywhere", q: "", feed: "", cls: "", place: text })} />
        )}
      </div>
    </TipLayer>
  );
}

/** The line under the title: what the pipeline holds and how the last read went. */
function Sub({ data, error }: { data: Overview | null; error: string | null }) {
  if (!data) return <p className="src-sub">{error ? "The numbers did not load." : "Reading…"}</p>;
  const h = data.header;
  return (
    <p className="src-sub">
      <b>{fmt(h.feeds)}</b> feeds · <b>{fmt(h.followed)}</b> companies followed · <b>{fmt(h.open)}</b> open postings ·{" "}
      {h.lastRun ? (
        <>
          last read {readWords(h.lastRun.at)}
          {h.lastRun.tookMs ? `, took ${Math.floor(h.lastRun.tookMs / 60_000)} min ${String(Math.round((h.lastRun.tookMs % 60_000) / 1000)).padStart(2, "0")} s` : ""}
        </>
      ) : (
        "not read yet"
      )}{" "}
      · <span className={h.failed ? "bad" : ""}>{fmt(h.failed)} failed</span> · <span className={h.needLook ? "warn" : ""}>{fmt(h.needLook)} need a look</span>
    </p>
  );
}

function Feeds({ route, go, cc, href }: { route: SourcesRoute; go: (n: Partial<SourcesRoute>, replace?: boolean) => void; cc: string; href: (feed: string) => string }) {
  const load = useLoad(getFeeds, "feeds");
  if (load.error && !load.data) return <Failed what="The feeds" error={load.error} onRetry={load.reload} />;
  if (!load.data) return <Skeleton rows={8} label="Reading the feeds" />;
  if (load.data.length === 0) return <Empty>No feed is set up.</Empty>;
  return <FeedsTab feeds={load.data} cc={cc} selected={route.id} hrefOf={href} onOpen={(f) => go({ tab: "feeds", id: f })} onClose={() => go({ id: null })} />;
}

function Sites({ seed }: { seed: McpView | null }) {
  const load = useLoad(getSites, "sites");
  const mcp = load.data ?? seed;
  if (load.error && !mcp) return <Failed what="The job sites" error={load.error} onRetry={load.reload} />;
  if (!mcp) return <Skeleton rows={3} label="Reading the job sites" />;
  return <SitesTab mcp={mcp} onChange={load.set} />;
}
