import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./places.css";
import { setGoto } from "./map-goto.ts";
import { askModel, getPlaceCompanies, getPlaceStats, getQueue, queueArea, queueCompany, removeAddress, typeAddress, type Bounds, type PlaceCompany, type PlaceStats, type QueueProgress } from "./places-api.ts";
import { PlacesMap, type CityDot } from "./places-map.tsx";
import { getOverview } from "./sources-api.ts";
import { Failed, fmt, Skeleton, useLoad } from "./sources-ui.tsx";

const WORLD: Bounds = [-180, -85, 180, 85];
const FROM: Record<string, string> = { text: "posting text", osm: "OpenStreetMap", page: "company page", hand: "typed by you" };
const rowKey = (c: { company: string; city: string }): string => `${c.company}|${c.city}`;
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** "about 40 seconds" for n companies at about one a second. */
export const takes = (n: number): string => (n < 60 ? `about ${Math.max(1, n)} ${n === 1 ? "second" : "seconds"}` : `about ${Math.round(n / 60)} min`);

function Ladder({ stats }: { stats: PlaceStats | null }) {
  const n = (v: number | undefined): string => (v === undefined ? "–" : fmt(v));
  const p = stats?.postings;
  return (
    <ol className="pl-ladder">
      <li>
        <span className="lbl">1 · posting text</span>
        <b>{n(p?.text)}</b>
        <span>The address or district is in the posting. Read by code.</span>
      </li>
      <li>
        <span className="lbl">2 · OpenStreetMap</span>
        <b>{n(p?.osm)}</b>
        <span>The company name looked up inside the posting&rsquo;s city. No model, no cost.</span>
      </li>
      <li>
        <span className="lbl">3 · company page</span>
        <b>{n(p?.page)}</b>
        <span>golem reads the contact page. Only for strong matches, or when you ask.</span>
      </li>
      <li>
        <span className="lbl">4 · city only</span>
        <b>{n(p?.cityOnly)}</b>
        <span>Shown at the city centre in one dashed bubble. You can type the address.</span>
      </li>
    </ol>
  );
}

function Progress({ q }: { q: QueueProgress }) {
  const what = q.current ? (q.current.how === "page" ? `golem is reading the page of ${q.current.company}` : `asking OpenStreetMap about ${q.current.company}${q.current.city ? ` in ${q.current.city}` : ""}`) : "";
  return (
    <p className="pl-prog" role="status">
      {q.running ? (
        <>
          <b>
            {fmt(q.done)} of {fmt(q.total)}
          </b>{" "}
          · {fmt(q.found)} found · {fmt(q.notFound)} not found{what ? ` · ${what}` : ""}
        </>
      ) : q.total ? (
        <>
          Done: {fmt(q.found)} found, {fmt(q.notFound)} not found of {fmt(q.total)} asked.
          {q.waiting ? ` ${fmt(q.waiting)} wait for another night.` : ""}
        </>
      ) : null}
      {q.error ? <span className="bad"> {q.error}</span> : null}
    </p>
  );
}

function Hand({ row, onDone, onClose }: { row: PlaceCompany; onDone: () => void; onClose: () => void }) {
  const [text, setText] = useState(row.source === "hand" ? row.address : "");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setWhy("Type the street and number first, for example Sample Road 12.");
    setBusy(true);
    setWhy("");
    try {
      await typeAddress(row.company, row.city, text.trim());
      onDone();
    } catch (err) {
      setWhy(said(err));
    }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    try {
      await removeAddress(row.company, row.city);
      onDone();
    } catch (err) {
      setWhy(said(err));
    }
    setBusy(false);
  };
  return (
    <form className="pl-hand" onSubmit={(e) => void save(e)}>
      <label>
        <span className="sr">Address of {row.company} in {row.city}</span>
        <input type="text" value={text} placeholder={`Street and number in ${row.city || "the city"}`} onChange={(e) => setText(e.target.value)} autoFocus />
      </label>
      <button type="submit" className="pbtn small" aria-busy={busy}>
        {busy ? "looking…" : "save"}
      </button>
      {row.source === "hand" ? (
        <button type="button" className="gbtn small" onClick={() => void remove()}>
          remove mine
        </button>
      ) : null}
      <button type="button" className="gbtn small" onClick={onClose}>
        cancel
      </button>
      {why ? (
        <p className="bad" role="alert">
          {why}
        </p>
      ) : null}
    </form>
  );
}

function fromWords(c: PlaceCompany, busy: boolean): string {
  if (busy) return "looking…";
  if (c.source) return `${FROM[c.source] ?? c.source}${c.approx ? " · one of several offices here" : ""}`;
  if (c.how === "district") return "district only";
  if (c.unmapped) return `address found, not on the map: ${c.unmapped}`;
  if (c.notFound) return "not found";
  return c.lookedUp ? "asked, no address kept" : "not looked up yet";
}

export function PlacesTab() {
  const stats = useLoad(getPlaceStats, "place-stats");
  const over = useLoad(() => getOverview("anywhere"), "ov|places");
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [debounced, setDebounced] = useState<Bounds>(WORLD);
  const [rows, setRows] = useState<PlaceCompany[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [queue, setQueue] = useState<QueueProgress | null>(null);
  const [watching, setWatching] = useState(false);
  const [asked, setAsked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  // The table follows the map, a moment after it stops.
  useEffect(() => {
    if (!bounds) return;
    const t = setTimeout(() => setDebounced(bounds), 400);
    return () => clearTimeout(t);
  }, [bounds]);
  useEffect(() => {
    let dead = false;
    getPlaceCompanies(debounced).then(
      (r) => !dead && (setRows(r), setError(null)),
      (e: unknown) => !dead && setError(said(e)),
    );
    return () => void (dead = true);
  }, [debounced, tick]);

  // Progress: once on opening (a night may be running), then every second while something runs.
  const running = queue?.running ?? false;
  const wasRunning = useRef(false);
  useEffect(() => void getQueue().then(setQueue, () => undefined), []);
  // After a request, keep reading the queue until it is empty: a short run may end before the first look, and the table is read again then.
  useEffect(() => {
    if (!running && !watching) return;
    const t = setInterval(
      () =>
        void getQueue().then((q) => {
          setQueue(q);
          if (watching && !q.running && q.pending === 0) {
            setWatching(false);
            setTick((n) => n + 1);
            stats.reload();
          }
        }, () => undefined),
      1000,
    );
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, watching]);
  useEffect(() => {
    if (wasRunning.current && !running) {
      setTick((n) => n + 1);
      stats.reload();
    }
    wasRunning.current = running;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const cities: CityDot[] = useMemo(() => (over.data?.map.cities ?? []).filter((c) => c.open > 0).map((c) => ({ city: c.city, cc: c.cc, lat: c.lat, lon: c.lon, open: c.open })), [over.data]);
  const onCity = useCallback((c: CityDot) => {
    setGoto({ lat: c.lat, lon: c.lon, zoom: 11.3 });
    window.location.hash = "#today";
  }, []);

  const refresh = () => (setTick((n) => n + 1), stats.reload());
  const note = (key: string, text: string) => setNotes((n) => ({ ...n, [key]: text }));
  const start = async (key: string, run: () => Promise<{ progress: QueueProgress; companies: number }>, doneText: string) => {
    setAsked((s) => new Set(s).add(key));
    note(key, "");
    try {
      const r = await run();
      setQueue(r.progress);
      if (r.companies === 0) note(key, doneText);
      setWatching(true);
    } catch (e) {
      note(key, said(e));
      setAsked((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
    }
  };

  const list = rows ?? [];
  const withAddress = list.filter((c) => c.address).length;
  const toAsk = list.filter((c) => !c.address && !c.notFound).length;
  const area = bounds ?? WORLD;
  const askedNow = (c: PlaceCompany) => running && asked.has(rowKey(c));

  return (
    <div className="pl">
      <section className="card" aria-labelledby="pl-map">
        <h2 className="ct" id="pl-map">
          Where the open postings are<span className="r">{fmt(stats.data?.postings.total ?? 0)} with a place · click a city to open Today there</span>
        </h2>
        <PlacesMap cities={cities} onBounds={setBounds} onCity={onCity} />
        <p className="note">The same real map as Today. One circle per city, its area the number of open postings. Hover a circle for the count.</p>
      </section>

      <section className="card" aria-labelledby="pl-steps">
        <h2 className="ct" id="pl-steps">
          How a posting gets its place<span className="r">four steps, cheapest first; the model is the last, and only on request</span>
        </h2>
        {stats.error && !stats.data ? <Failed what="The counts" error={stats.error} onRetry={stats.reload} /> : <Ladder stats={stats.data} />}
      </section>

      <section className="card" aria-labelledby="pl-co">
        <h2 className="ct" id="pl-co">
          Companies in the area on the map
          <span className="r">
            {fmt(list.length)} companies · {fmt(withAddress)} with an address
          </span>
        </h2>
        <div className="pl-bar">
          {toAsk > 0 ? (
            <>
              <button type="button" className="pbtn" onClick={() => void start("area", () => queueArea(area), "Nothing to ask here: every company is known or was asked lately.")}>
                Find addresses for the other {fmt(toAsk)}
              </button>
              <span className="note nomargin">
                {takes(toAsk)} (about one company a second) · no model cost
              </span>
            </>
          ) : (
            <span className="note nomargin">{rows ? "Every company here has an address, or was asked lately and is not on the map." : ""}</span>
          )}
          {notes["area"] ? <span className="bad" role="status">{notes["area"]}</span> : null}
        </div>
        {queue ? <Progress q={queue} /> : null}
        {error && !rows ? (
          <Failed what="The companies" error={error} onRetry={() => setTick((n) => n + 1)} />
        ) : !rows ? (
          <Skeleton rows={5} label="Reading the companies" />
        ) : list.length === 0 ? (
          <p className="note nomargin">No open posting has a place in this part of the map. Move or zoom the map.</p>
        ) : (
          <table className="t stack pl-table">
            <caption className="sr">Companies with open postings in the area on the map</caption>
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col" className="num">Postings</th>
                <th scope="col">Address</th>
                <th scope="col">From</th>
                <th scope="col"><span className="sr">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                const key = rowKey(c);
                return (
                  <tr key={key}>
                    <td data-label="Company" className="nm first">
                      {c.company}
                      {c.city ? <small className="pl-city"> · {c.city}</small> : null}
                    </td>
                    <td data-label="Postings" className="num">{fmt(c.postings)}</td>
                    <td data-label="Address">{c.address ? c.address : <span className="sm">city only</span>}</td>
                    <td data-label="From" className="sm">{fromWords(c, askedNow(c))}</td>
                    <td className="act">
                      <span className="pl-acts">
                        {c.address ? (
                          <button type="button" className="lnk" onClick={() => setOpen(open === key ? null : key)}>fix</button>
                        ) : (
                          <>
                            <button type="button" className="lnk" onClick={() => void start(key, () => queueCompany(c.company, c.city), "Asked lately already; the answer is above.")}>look up</button>
                            <button type="button" className="lnk" onClick={() => setOpen(open === key ? null : key)}>type it</button>
                            <button type="button" className="lnk" onClick={() => void start(key, () => askModel(c.company), "golem has no page to read for this company.")}>ask golem to read the company page</button>
                          </>
                        )}
                      </span>
                      {notes[key] ? <p className="sm" role="status">{notes[key]}</p> : null}
                      {open === key ? <Hand row={c} onClose={() => setOpen(null)} onDone={() => (setOpen(null), refresh())} /> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {list.length >= 500 ? <p className="note">Only the first 500 are shown, strong matches first. Zoom in to see the rest.</p> : null}
      </section>
    </div>
  );
}
