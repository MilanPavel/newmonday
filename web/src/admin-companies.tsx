import { useEffect, useRef, useState } from "react";
import { CompanyLogo } from "./company-logo.tsx";
import { exportDirectory, getDirectory, lookupLogo, lookupOffices, lookupSite, lookupSystem, PAGE_SIZE, type DirFilter, type DirRow, type Exported, type OfficesAnswer, type SiteAnswer, type SystemAnswer } from "./directory-api.ts";
import { typeAddress } from "./places-api.ts";
import { followBoard } from "./sources-api.ts";
import { dayLabel, Failed, fmt, Skeleton, useLoad } from "./sources-ui.tsx";

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- fix an address by hand ------------------------------------------------------------------------------------------------

/** The address of a company in a city, typed by hand. It wins over everything the app found, and it is never exported. */
function FixForm({ company, city: first, onDone, onClose }: { company: string; city: string; onDone: () => void; onClose: () => void }) {
  const [city, setCity] = useState(first);
  const [address, setAddress] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!city.trim() || !address.trim()) return setWhy("Type the city and the street and number first, for example Prague and Sample Road 12.");
    setBusy(true);
    setWhy("");
    try {
      await typeAddress(company, city.trim(), address.trim());
      onDone();
    } catch (err) {
      setWhy(said(err));
    }
    setBusy(false);
  };
  return (
    <form className="adm-fix" onSubmit={(e) => void save(e)} aria-label={`Fix the address of ${company}`}>
      <label>
        <span className="sr">City of {company}</span>
        <input type="text" value={city} placeholder="City" onChange={(e) => setCity(e.target.value)} autoFocus />
      </label>
      <label>
        <span className="sr">Street and number of {company}</span>
        <input type="text" value={address} placeholder="Street and number" onChange={(e) => setAddress(e.target.value)} />
      </label>
      <button type="submit" className="abtn pri" aria-busy={busy}>
        {busy ? "looking…" : "save"}
      </button>
      <button type="button" className="abtn" onClick={onClose}>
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

// ---- add companies by name or link -------------------------------------------------------------------------------------------

type Cell<T> = { s: "wait" } | { s: "work" } | { s: "done"; v: T } | { s: "fail"; why: string };
const WAIT = { s: "wait" } as const;

type Line = {
  id: number;
  text: string;
  /** The name once the first step knows it. */
  name: string;
  link: string;
  site: Cell<SiteAnswer>;
  system: Cell<SystemAnswer>;
  offices: Cell<OfficesAnswer>;
  logo: Cell<{ has: boolean }>;
  follow: "" | "working" | "done" | { error: string };
  fixing: boolean;
  giving: boolean;
};

const MAX_LINES = 40;
const lineOf = (id: number, text: string): Line => ({ id, text, name: text, link: "", site: WAIT, system: WAIT, offices: WAIT, logo: WAIT, follow: "", fixing: false, giving: false });

/** The lines of the box: one per line, empty ones and repeats dropped. */
export const linesOf = (text: string): string[] => {
  const seen = new Set<string>();
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !seen.has(l.toLowerCase()) && (seen.add(l.toLowerCase()), true));
};

function CellView<T>({ c, children }: { c: Cell<T>; children: (v: T) => React.ReactNode }) {
  if (c.s === "wait") return <span className="sub">·</span>;
  if (c.s === "work") return <span className="sub">…</span>;
  if (c.s === "fail") return <span className="bad" title={c.why}>did not answer</span>;
  return <>{children(c.v)}</>;
}

function jobsWords(a: SystemAnswer): React.ReactNode {
  if (a.found) {
    // Several boards (one company, several brands): the count, and the jobs of all of them.
    const n = a.boards?.length ?? 1;
    const jobs = (a.boards ?? [a]).reduce((t, b) => t + b.open, 0);
    const sys = new Set((a.boards ?? [a]).map((b) => b.feed)).size > 1 ? "Several systems" : a.system;
    return (
      <span title={a.did}>
        {sys}
        {n > 1 ? ` · ${n} boards` : ""} · {fmt(jobs)} {jobs === 1 ? "job" : "jobs"}
      </span>
    );
  }
  if (a.known) return <span className="wn">{a.system} · known, not readable yet</span>;
  if (a.incomplete) return <span className="wn">did not answer · look up again</span>;
  return (
    <span className="bad" title={a.did}>
      not found
    </span>
  );
}

function AddByName({ onChanged }: { onChanged: () => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Line[]>([]);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const chain = useRef<Promise<void>>(Promise.resolve());
  const stopped = useRef(false);
  const next = useRef(0);
  const patch = (id: number, p: Partial<Line>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...p } : r)));

  /** The four steps of one line, one request each; a step that fails shows in its cell and the next still runs. */
  const run = async (id: number, line: string, asName: string) => {
    const step = async <T,>(key: "site" | "system" | "offices" | "logo", ask: () => Promise<T>): Promise<T | null> => {
      if (stopped.current) return null;
      patch(id, { [key]: { s: "work" } } as Partial<Line>);
      try {
        const v = await ask();
        patch(id, { [key]: { s: "done", v } } as Partial<Line>);
        return v;
      } catch (e) {
        patch(id, { [key]: { s: "fail", why: said(e) } } as Partial<Line>);
        return null;
      }
    };
    const site = await step("site", () => lookupSite(line, asName));
    const name = site?.name || asName || line;
    patch(id, { name, link: site?.link ?? "" });
    await step("system", () => lookupSystem(name, site?.link ?? ""));
    await step("offices", () => lookupOffices(name));
    await step("logo", () => lookupLogo(name));
    if (!stopped.current) onChanged();
  };
  const queue = (id: number, line: string, asName: string) => {
    chain.current = chain.current.then(() => run(id, line, asName)).catch(() => undefined);
    return chain.current;
  };

  const start = () => {
    const lines = linesOf(text);
    if (lines.length === 0) return setNote("Type a company name, a website or a careers link, one on each line.");
    const used = lines.slice(0, MAX_LINES);
    setNote(lines.length > MAX_LINES ? `Only the first ${MAX_LINES} lines are looked up. Paste the rest after these are done.` : `${used.length} ${used.length === 1 ? "company" : "companies"}, one after the other, so no site is asked many things at once.`);
    stopped.current = false;
    const made = used.map((t) => lineOf(++next.current, t));
    setRows(made);
    setRunning(true);
    made.forEach((r) => void queue(r.id, r.text, ""));
    chain.current = chain.current.then(() => setRunning(false));
  };
  const stop = () => {
    stopped.current = true;
    setRunning(false);
    setNote("Stopped. Lines not looked up yet were left alone.");
  };
  const follow = async (r: Line) => {
    if (r.system.s !== "done" || !r.system.v.found) return;
    const { feed, slug, boards } = r.system.v;
    patch(r.id, { follow: "working" });
    try {
      await followBoard(r.name, feed, slug, boards);
      patch(r.id, { follow: "done" });
      onChanged();
    } catch (e) {
      patch(r.id, { follow: { error: said(e) } });
    }
  };
  const give = (r: Line, link: string) => {
    patch(r.id, { giving: false, site: WAIT, system: WAIT, offices: WAIT, logo: WAIT });
    stopped.current = false;
    void queue(r.id, link, r.name);
  };

  return (
    <section aria-labelledby="add-h">
      <h2 className="adm-h" id="add-h">
        Add companies by name or link
      </h2>
      <div className="adm-two">
        <div className="adm-box">
          <label htmlFor="bulk" className="sub">
            One per line. A name, a website, or a link to a careers page. No model is used.
          </label>
          <textarea id="bulk" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Example Labs\nexample.com\nhttps://example.com/careers"} />
          <div className="adm-go">
            <button type="button" className="abtn pri" onClick={start} aria-busy={running}>
              Look up
            </button>
            {running ? (
              <button type="button" className="abtn" onClick={stop}>
                Stop
              </button>
            ) : null}
            <span className="sub">site → hiring system → offices → logo</span>
          </div>
          {note ? (
            <p className="sub" role="status">
              {note}
            </p>
          ) : null}
        </div>
        <div className="adm-box wide">
          <table className="t" aria-label="The lookups">
            <thead>
              <tr>
                <th>Company</th>
                <th>Site</th>
                <th>Jobs from</th>
                <th>Offices</th>
                <th>Logo</th>
                <th><span className="sr">What to do</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="sub">
                    Results show here, one line per company, as each step finishes.
                  </td>
                </tr>
              ) : null}
              {rows.map((r) => (
                <LineRow key={r.id} r={r} onFollow={() => void follow(r)} onFix={() => patch(r.id, { fixing: !r.fixing })} onGive={(link) => give(r, link)} onAsk={() => patch(r.id, { giving: !r.giving })} onFixed={() => (patch(r.id, { fixing: false }), onChanged())} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function LineRow({ r, onFollow, onFix, onGive, onAsk, onFixed }: { r: Line; onFollow: () => void; onFix: () => void; onGive: (link: string) => void; onAsk: () => void; onFixed: () => void }) {
  const [link, setLink] = useState("");
  const finished = r.logo.s === "done" || r.logo.s === "fail";
  const board = r.system.s === "done" && r.system.v.found;
  const city = r.offices.s === "done" ? (r.offices.v.first.split(" · ")[0] ?? "") : "";
  return (
    <>
      <tr data-line={r.text}>
        <td>
          <b>{r.site.s === "done" || r.name ? r.name : r.text}</b>
        </td>
        <td>
          <CellView c={r.site}>{(v) => (v.site ? <span title={v.how}>{v.site}</span> : <span className="sub">{v.how || "not found"}</span>)}</CellView>
        </td>
        <td>
          <CellView c={r.system}>{jobsWords}</CellView>
        </td>
        <td>
          <CellView c={r.offices}>{(v) => (v.count > 0 ? `${v.count} · ${v.first}` : <span className="sub" title={v.note}>none yet</span>)}</CellView>
        </td>
        <td>
          <CellView c={r.logo}>{(v) => <CompanyLogo name={r.name} has={v.has} />}</CellView>
        </td>
        <td className="adm-acts">
          {finished ? (
            <>
              {board ? (
                r.follow === "done" ? (
                  <span className="sub">following</span>
                ) : (
                  <button type="button" className="linkbtn" onClick={onFollow} aria-busy={r.follow === "working"}>
                    follow
                  </button>
                )
              ) : (
                <button type="button" className="linkbtn" onClick={onAsk}>
                  give a link
                </button>
              )}
              {" · "}
              <button type="button" className="linkbtn" onClick={onFix}>
                fix
              </button>
              {typeof r.follow === "object" ? (
                <div className="bad" role="alert">
                  {r.follow.error}
                </div>
              ) : null}
            </>
          ) : null}
        </td>
      </tr>
      {r.giving ? (
        <tr>
          <td colSpan={6}>
            <form
              className="adm-fix"
              onSubmit={(e) => {
                e.preventDefault();
                if (link.trim()) onGive(link.trim());
              }}
            >
              <label>
                <span className="sr">A link for {r.name}</span>
                <input type="text" value={link} placeholder="The company's website or careers link" onChange={(e) => setLink(e.target.value)} autoFocus />
              </label>
              <button type="submit" className="abtn pri">
                Look up again
              </button>
              <button type="button" className="abtn" onClick={onAsk}>
                cancel
              </button>
            </form>
          </td>
        </tr>
      ) : null}
      {r.fixing ? (
        <tr>
          <td colSpan={6}>
            <FixForm company={r.name} city={city} onDone={onFixed} onClose={onFix} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

// ---- the directory -------------------------------------------------------------------------------------------------------------

const knownWords = (r: DirRow): string => (r.known === "shipped" ? "shipped" : r.known === "hand" ? "by hand" : r.from ? `found · ${r.from}` : "found");

function Directory({ initialQ, tick, onChanged }: { initialQ: string; tick: number; onChanged: () => void }) {
  const [typed, setTyped] = useState(initialQ);
  const [q, setQ] = useState(initialQ);
  const [filter, setFilter] = useState<DirFilter>("");
  const [offset, setOffset] = useState(0);
  const [fixing, setFixing] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [typed]);
  const load = useLoad(() => getDirectory({ q, filter, offset }), `dir|${q}|${filter}|${offset}|${tick}`);
  const d = load.data;
  const pick = (f: DirFilter) => {
    setFilter(f);
    setOffset(0);
  };
  const c = d?.counts;
  return (
    <section aria-labelledby="dir-h">
      <h2 className="adm-h" id="dir-h">
        Directory
      </h2>
      <div className="rn-chips" role="group" aria-label="Filter the directory">
        <input type="search" className="adm-find" placeholder="find a company" aria-label="Find a company" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="button" className={filter === "" ? "on" : undefined} aria-pressed={filter === ""} onClick={() => pick("")}>
          all
        </button>
        <button type="button" className={filter === "no-address" ? "on" : undefined} aria-pressed={filter === "no-address"} onClick={() => pick("no-address")}>
          no address{c ? ` ${fmt(c.noAddress)}` : ""}
        </button>
        <button type="button" className={filter === "no-logo" ? "on" : undefined} aria-pressed={filter === "no-logo"} onClick={() => pick("no-logo")}>
          no logo{c ? ` ${fmt(c.noLogo)}` : ""}
        </button>
        <button type="button" className={filter === "by-hand" ? "on" : undefined} aria-pressed={filter === "by-hand"} onClick={() => pick("by-hand")}>
          fixed by hand{c ? ` ${fmt(c.byHand)}` : ""}
        </button>
      </div>
      {load.error && !d ? (
        <Failed what="The directory" error={load.error} onRetry={load.reload} />
      ) : !d ? (
        <Skeleton rows={8} label="Reading the directory" />
      ) : (
        <>
          <table className="t stack">
            <caption className="sr">The companies the app knows, one row each</caption>
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col">Site</th>
                <th scope="col">Jobs from</th>
                <th scope="col">Offices</th>
                <th scope="col">Known from</th>
                <th scope="col">Checked</th>
                <th scope="col"><span className="sr">Fix</span></th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <DirTableRow key={r.key} r={r} fixing={fixing === r.key} onFix={() => setFixing(fixing === r.key ? null : r.key)} onFixed={() => (setFixing(null), onChanged())} />
              ))}
              {d.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="sm">
                    {d.counts.companies === 0 ? "No company is known yet. Add some above." : "No company matches."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <div className="adm-pager">
            <span className="sub">
              {d.total === 0 ? "0 companies" : `${fmt(offset + 1)}–${fmt(Math.min(offset + PAGE_SIZE, d.total))} of ${fmt(d.total)}`}
            </span>
            <button type="button" className="abtn" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </button>
            <button type="button" className="abtn" disabled={offset + PAGE_SIZE >= d.total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function DirTableRow({ r, fixing, onFix, onFixed }: { r: DirRow; fixing: boolean; onFix: () => void; onFixed: () => void }) {
  return (
    <>
      <tr data-company={r.name}>
        <td data-label="Company" className="first">
          <CompanyLogo name={r.name} has={r.logo} /> <b>{r.name}</b>
        </td>
        <td data-label="Site">{r.site || <span className="sm">–</span>}</td>
        <td data-label="Jobs from">{r.jobs ? `${r.jobs.system}${r.jobs.followed ? " · followed" : ""}` : <span className="sm">–</span>}</td>
        <td data-label="Offices">
          {r.offices.count === 0 ? <span className="wn">no address</span> : !r.hasAddress ? <span className="wn">city only: {r.offices.first}</span> : `${r.offices.first}${r.offices.count > 1 ? ` · +${r.offices.count - 1}` : ""}`}
        </td>
        <td data-label="Known from">{knownWords(r)}</td>
        <td data-label="Checked">{r.checked ? dayLabel(r.checked) : <span className="sm">–</span>}</td>
        <td>
          <button type="button" className="linkbtn" onClick={onFix} aria-expanded={fixing}>
            fix
          </button>
        </td>
      </tr>
      {fixing ? (
        <tr>
          <td colSpan={7}>
            <FixForm company={r.name} city={r.offices.first.split(" · ")[0] ?? ""} onDone={onFixed} onClose={onFix} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

// ---- export ------------------------------------------------------------------------------------------------------------------------

function ExportBox({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<Exported | null>(null);
  const [why, setWhy] = useState("");
  const go = async () => {
    setBusy(true);
    setWhy("");
    try {
      setOut(await exportDirectory());
      onDone();
    } catch (e) {
      setWhy(said(e));
    }
    setBusy(false);
  };
  return (
    <div className="adm-export">
      <button type="button" className="abtn" onClick={() => setOpen(!open)} aria-expanded={open}>
        Export to the app&rsquo;s directory…
      </button>
      {open ? (
        <div className="adm-box" role="region" aria-label="Export to the app's directory">
          <p>
            This writes the directory files in the app&rsquo;s own folder (<code>data/companies</code>), from what the app knows now. It only writes files on this computer. It never pushes anything.
          </p>
          <div className="adm-go">
            <button type="button" className="abtn pri" onClick={() => void go()} aria-busy={busy}>
              {busy ? "Writing…" : "Write the files"}
            </button>
          </div>
          {why ? (
            <p className="bad" role="alert">
              {why}
            </p>
          ) : null}
          {out ? (
            <div role="status">
              <p>
                <b>
                  Wrote {fmt(out.companies)} {out.companies === 1 ? "company" : "companies"} and {fmt(out.offices)} {out.offices === 1 ? "office" : "offices"}.
                </b>{" "}
                {out.written.length === 0 && out.removed.length === 0 ? "No file changed: the directory already matches the files." : `Changed: ${[...out.written, ...out.removed.map((f) => `${f} (removed)`)].join(", ")}.`}
              </p>
              {out.written.length > 0 || out.removed.length > 0 ? <p className="sub">Next: look at the change (git diff data/companies), commit these files and open a pull request. A person reads it before it merges. Nothing was pushed.</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function HowShips() {
  return (
    <details className="adm-how">
      <summary>How the directory ships with the app</summary>
      <div className="adm-two">
        <pre>{`// data/companies/a.jsonl   (one company per line, sorted)
{"id":"apify","name":"Apify","aliases":["Apify Technologies"],
 "site":"apify.com",
 "jobs":{"system":"ashby","slug":"apify"},
 "offices":[{"city":"Prague","cc":"CZ","street":"Sample Road 12",
   "lat":50.0812,"lon":14.4254,
   "from":"site","checked":"2026-12-01"}],
 "logo":{"url":"https://apify.com/apple-touch-icon.png",
   "sha":"9c1e…"}}`}</pre>
        <div className="adm-box">
          <b>Rules</b>
          <p>Export writes only public facts about companies. Nothing about a person, a search or a score.</p>
          <p>Each office keeps where it came from (site, OpenStreetMap, Wikidata, register), so the licence is clear. An address typed by hand is never exported.</p>
          <p>On first start the files are loaded. Later starts add only new lines.</p>
          <p>Order of trust stays: by hand, then the app&rsquo;s own finding, then the shipped directory.</p>
          <p>Export writes the files in the app&rsquo;s folder. A person commits them and opens a pull request, and reads it before it merges.</p>
          <p>Logos: the link and a check sum are shipped; the picture is fetched on first use.</p>
        </div>
      </div>
    </details>
  );
}

/** Admin → Companies: who the app knows, adding companies by name or link, and the directory that ships with the app. */
export function CompaniesPage({ initialQ }: { initialQ: string }) {
  const [tick, setTick] = useState(0);
  const counts = useLoad(() => getDirectory({ q: "", filter: "", offset: 0 }).then((p) => p.counts), `counts|${tick}`);
  const changed = () => setTick((n) => n + 1);
  const c = counts.data;
  const pct = (n: number): string => (c && c.companies > 0 ? `${Math.round((n / c.companies) * 100)} %` : "–");
  return (
    <>
      <p className="adm-sub">The directory: who the company is, where its offices are, its logo, where it posts jobs.</p>
      {counts.error && !c ? (
        <Failed what="The company counts" error={counts.error} onRetry={counts.reload} />
      ) : (
        <div className="tiles" aria-label="The directory in numbers">
          <div className="tile">
            <span className="lbl">Companies</span>
            <b>{c ? fmt(c.companies) : "–"}</b>
            <span className="sub">{c ? fmt(c.followed) : "–"} followed</span>
          </div>
          <div className="tile good">
            <span className="lbl">Came with the app</span>
            <b>{c ? fmt(c.shipped) : "–"}</b>
            <span className="sub">from the directory in the repo, there on first start</span>
          </div>
          <div className="tile work">
            <span className="lbl">With an address</span>
            <b>{c ? fmt(c.withAddress) : "–"}</b>
            <span className="sub">{c ? pct(c.withAddress) : "–"} of the companies</span>
          </div>
          <div className="tile work">
            <span className="lbl">With a logo</span>
            <b>{c ? fmt(c.withLogo) : "–"}</b>
            <span className="sub">{c ? pct(c.withLogo) : "–"} · read from the company&rsquo;s own site</span>
          </div>
        </div>
      )}
      <AddByName onChanged={changed} />
      <Directory initialQ={initialQ} tick={tick} onChanged={changed} />
      <ExportBox onDone={changed} />
      <HowShips />
    </>
  );
}
