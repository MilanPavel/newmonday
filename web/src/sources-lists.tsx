import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { followBoard, getCompanies, getPlaces, getPostings, getReasoning, resolveCompany, unfollowCompany, type BoardFound, type CompanyRow, type FeedRow, type Resolved, type PostingRow, type Reasoning, type Scope } from "./sources-api.ts";
import { todayMatchHash } from "./routes.ts";
import { Panel } from "./sources-feeds.tsx";
import { Employers } from "./sources-employers.tsx";
import { CLASS_ORDER, classLabel, dayLabel, Empty, Failed, fmt, Skeleton, useLoad, whenWords } from "./sources-ui.tsx";

const PAGE = 100;

// ---- companies -----------------------------------------------------------------------------------------------------

const SYSTEMS: Record<string, string> = {
  workday: "Workday", eightfold: "Eightfold", successfactors: "SuccessFactors", oracle: "Oracle", taleo: "Taleo", icims: "iCIMS", teamtailor: "Teamtailor", recruitee: "Recruitee", bamboohr: "BambooHR",
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", smartrecruiters: "SmartRecruiters", workable: "Workable", personio: "Personio",
};

const jobs = (n: number, more = false): string => `${more ? "at least " : ""}${fmt(n)} open ${n === 1 ? "job" : "jobs"}`;

/** What was tried, short: the ids grouped by system ("Greenhouse (acme, acmehq)"), other notes as they are. */
export function triedWords(tried: string[]): string[] {
  const by = new Map<string, string[]>();
  const out: string[] = [];
  for (const t of tried) {
    const m = /^(\w+) "(.+)"$/.exec(t);
    if (!m) {
      out.push(t);
      continue;
    }
    const list = by.get(m[1] as string) ?? [];
    list.push(m[2] as string);
    by.set(m[1] as string, list);
  }
  return [...[...by].map(([sys, ids]) => `${sys} (${ids.join(", ")})`), ...out];
}

/** Add a company: one field takes a name or a careers address; the answer is in plain words, and following is one more click. */
function AddCompany({ onFollowed, extra }: { onFollowed: () => void; extra?: ReactNode }) {
  const [ask, setAsk] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState("");
  const [result, setResult] = useState<Resolved | { error: string } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const look = (name: string, careers: string) => {
    if (busy) return;
    if (!name.trim()) {
      setResult({ error: "Type a company name or paste its careers link first, for example Pure Storage." });
      return;
    }
    setBusy(true);
    setResult(null);
    setSaid(null);
    setAsked(name.trim());
    resolveCompany(name.trim(), careers.trim()).then(
      (r) => {
        setResult(r);
        setBusy(false);
      },
      (err: unknown) => {
        setResult({ error: `${err instanceof Error ? err.message : String(err)}. Nothing was changed; try again.` });
        setBusy(false);
      },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    look(ask, "");
  };
  const follow = (r: BoardFound) => {
    // A typed name is the company's name; a pasted address has none, so the board's own name stands.
    const typedLink = /^https?:\/\/|^[\w-]+(\.[\w-]+)+\//i.test(asked);
    const name = (typedLink ? r.boardName || r.slug : asked).slice(0, 80);
    setSaid(null);
    followBoard(name, r.feed, r.slug).then(
      (f) => {
        setSaid({ ok: true, text: f.note });
        setResult(null);
        setAsk("");
        onFollowed();
      },
      (err: unknown) => setSaid({ ok: false, text: `${name} was not followed: ${err instanceof Error ? err.message : String(err)}.` }),
    );
  };
  const found = result && !("error" in result) && !("notFound" in result) ? result : null;
  const lost = result && "notFound" in result ? result : null;
  return (
    <div className="followbox">
      <form className="tools" onSubmit={submit}>
        <input className="in follow" aria-label="Add a company" placeholder="Add a company: its name or its careers link" value={ask} onChange={(e) => setAsk(e.target.value)} />
        <button className="pbtn" type="submit" aria-busy={busy || undefined}>
          {busy ? "Looking…" : "Look"}
        </button>
        <span className="note inline">looks for its job board on Greenhouse, Lever, Ashby, SmartRecruiters, Workable and Personio, and on its careers page</span>
        {extra}
      </form>
      {busy ? (
        <p className="srcmsg" role="status">
          Looking for {asked}. This asks one place every two seconds, so it can take a minute.
        </p>
      ) : null}
      {result && "error" in result ? (
        <p className="srcmsg bad" role="alert">
          {result.error}
        </p>
      ) : null}
      {found ? (
        <div className="srcmsg" role="status">
          <p>
            Found on {SYSTEMS[found.feed] ?? found.feed}: {jobs(found.open, found.truncated)}, {fmt(found.inCountry)} in {found.homeCountry || "your country"}.
            {found.boardName ? ` The board calls itself ${found.boardName}.` : ""}
          </p>
          <button className="pbtn" type="button" onClick={() => follow(found)}>
            Follow
          </button>
        </div>
      ) : null}
      {lost && lost.system ? (
        <p className="srcmsg" role="status">
          Not found on the systems newMonday reads. Its careers page uses {SYSTEMS[lost.system] ?? lost.system}, which is not read yet.
        </p>
      ) : null}
      {lost && !lost.system ? (
        <div className="srcmsg" role="status">
          <p>
            Nothing found: tried {triedWords(lost.tried).join("; ")}.
            {lost.incomplete ? " Some places did not answer, so it may work if you try again later." : ""}
          </p>
          <form
            className="tools"
            onSubmit={(e) => {
              e.preventDefault();
              look(asked, link);
            }}
          >
            <input className="in follow" aria-label="Its careers link" placeholder="Paste its careers link" value={link} onChange={(e) => setLink(e.target.value)} />
            <button className="pbtn" type="submit">
              Look again
            </button>
          </form>
        </div>
      ) : null}
      {said ? (
        <p className={said.ok ? "srcmsg ok" : "srcmsg bad"} role={said.ok ? "status" : "alert"}>
          {said.text}
        </p>
      ) : null}
    </div>
  );
}

export function CompaniesTab({ scope, q, setQ }: { scope: Scope | null; q: string; setQ: (q: string) => void }) {
  const [typed, setTyped] = useState(q);
  useEffect(() => {
    if (typed === q) return;
    const t = setTimeout(() => setQ(typed), 200);
    return () => clearTimeout(t);
  }, [typed, q, setQ]);
  const load = useLoad(() => getCompanies({ scope, q }), `${scope}|${q}`);
  const [shown, setShown] = useState(PAGE);
  const [byUs, setByUs] = useState(false);
  const [asking, setAsking] = useState<number | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const rows = byUs ? (load.data?.filter((c) => c.addedBy) ?? null) : load.data;
  const unfollow = (c: CompanyRow) => {
    setAsking(null);
    unfollowCompany(c.id).then(
      (r) => {
        setSaid({ ok: true, text: `${r.name} is no longer followed.${r.closed ? ` Its ${fmt(r.closed)} open ${r.closed === 1 ? "posting is" : "postings are"} closed now.` : ""}` });
        load.reload();
      },
      (e: unknown) => setSaid({ ok: false, text: `${c.name} is still followed: ${e instanceof Error ? e.message : String(e)}.` }),
    );
  };
  return (
    <>
      <AddCompany
        onFollowed={load.reload}
        extra={
          <>
            <label className="sr" htmlFor="coq">Filter the companies by name</label>
            <input className="in filter" id="coq" placeholder="filter" value={typed} onChange={(e) => (setTyped(e.target.value), setShown(PAGE))} />
            <label className="chk">
              <input type="checkbox" checked={byUs} onChange={(e) => (setByUs(e.target.checked), setShown(PAGE))} /> added by newMonday
            </label>
          </>
        }
      />
      <Employers onFollowed={load.reload} />
      {said ? (
        <p className={said.ok ? "srcmsg ok" : "srcmsg bad"} role={said.ok ? "status" : "alert"}>
          {said.text}
        </p>
      ) : null}
      {load.error && !rows ? (
        <Failed what="The companies" error={load.error} onRetry={load.reload} />
      ) : !rows ? (
        <Skeleton rows={6} label="Reading the companies" />
      ) : rows.length === 0 ? (
        <Empty>{byUs ? <>newMonday has not followed a company by itself{q ? <> that matches &ldquo;{q}&rdquo;</> : null} yet.</> : q ? <>No followed company matches &ldquo;{q}&rdquo;.</> : <>No company is followed yet. Type a name above and newMonday finds its job board.</>}</Empty>
      ) : (
        <>
          <table className="t stack companies">
            <caption className="sr">Followed companies, problems first</caption>
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col">Feed</th>
                <th scope="col" className="num">Open</th>
                <th scope="col" className="num">In scope</th>
                <th scope="col" className="num">Your kind</th>
                <th scope="col">Last answered</th>
                <th scope="col">Problem</th>
                <th scope="col"><span className="sr">Unfollow</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((c) => (
                <tr key={c.id}>
                  <td data-label="Company" className="nm first">
                    {c.name}
                    {c.addedBy ? <span className="by sm">{c.addedBy.note}</span> : null}
                  </td>
                  <td data-label="Feed" className="sm">{c.feedName}</td>
                  <td data-label="Open" className="num">{fmt(c.open)}</td>
                  <td data-label="In scope" className="num">{fmt(c.inScope)}</td>
                  <td data-label="Your kind" className="num">{fmt(c.yourKind)}</td>
                  <td data-label="Last answered" className="sm">{whenWords(c.lastAnswered)}</td>
                  <td data-label="Problem" className="prob">{c.problem ? <span className="er">{c.problem}</span> : c.capped ? <span className="warn">read up to the page cap</span> : null}</td>
                  <td className="act">
                    {asking === c.id && !c.addedBy ? (
                      <span className="ask" role="group" aria-label={`Unfollow ${c.name}?`}>
                        <span className="sm">Unfollow {c.name}? Its open postings close.</span>
                        <button type="button" className="dbtn" onClick={() => unfollow(c)}>
                          yes, unfollow
                        </button>
                        <button type="button" className="gbtn" autoFocus onClick={() => setAsking(null)}>
                          keep
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="gbtn small" onClick={() => (c.addedBy ? (setSaid(null), unfollow(c)) : (setAsking(c.id), setSaid(null)))} aria-label={`Unfollow ${c.name}`}>
                        unfollow
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            Showing {fmt(Math.min(shown, rows.length))} of {fmt(rows.length)}. Problems first, then by open postings.
          </p>
          {shown < rows.length ? (
            <button type="button" className="gbtn more" onClick={() => setShown((n) => n + PAGE)}>
              Show {fmt(Math.min(PAGE, rows.length - shown))} more
            </button>
          ) : null}
        </>
      )}
    </>
  );
}

// ---- postings --------------------------------------------------------------------------------------------------------

export type PostingFilter = { q: string; feed: string; cls: string; place: string };

export function PostingsTab({
  scope, cc, scopeName, feeds, filter, setFilter, selected, hrefOf, onOpen, onClose,
}: {
  scope: Scope | null; cc: string; scopeName: string; feeds: FeedRow[]; filter: PostingFilter; setFilter: (f: PostingFilter) => void; selected: number | null; hrefOf: (id: number) => string; onOpen: (id: number) => void; onClose: () => void;
}) {
  const [typed, setTyped] = useState(filter.q);
  useEffect(() => {
    if (typed === filter.q) return;
    const t = setTimeout(() => setFilter({ ...filter, q: typed }), 220);
    return () => clearTimeout(t);
  }, [typed, filter, setFilter]);
  const key = `${scope}|${filter.q}|${filter.feed}|${filter.cls}|${filter.place}`;
  const [pages, setPages] = useState<{ key: string; rows: PostingRow[]; next: string | null; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    getPostings({ scope, ...filter }).then(
      (p) => alive && (setError(null), setPages({ key, rows: p.postings, next: p.next, total: p.total })),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` holds every part of the filter
  }, [key, tick]);
  const current = pages && pages.key === key ? pages : null;
  const loadMore = () => {
    if (!current?.next || more) return;
    setMore(true);
    getPostings({ scope, ...filter, after: current.next }).then(
      (p) => {
        setPages((old) => (old && old.key === key ? { ...old, rows: [...old.rows, ...p.postings], next: p.next } : old));
        setMore(false);
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setMore(false);
      },
    );
  };
  const filtered = Boolean(filter.q || filter.feed || filter.cls || filter.place);
  return (
    <>
      <div className="tools">
        <label className="sr" htmlFor="pq">Search title or company</label>
        <input className="in search" id="pq" placeholder="title or company" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <label className="sr" htmlFor="pf">Feed</label>
        <select className="in" id="pf" value={filter.feed} onChange={(e) => setFilter({ ...filter, feed: e.target.value })}>
          <option value="">all feeds</option>
          {feeds.map((f) => (
            <option key={f.feed} value={f.feed}>{f.name}</option>
          ))}
          <option value="mcp:startupjobs">StartupJobs.cz (your finds)</option>
          <option value="mcp:hitprace">Hitprace.cz (your finds)</option>
          <option value="mcp:jobicy">Jobicy (your finds)</option>
          <option value="mcp:himalayas">Himalayas (your finds)</option>
        </select>
        <label className="sr" htmlFor="pc">Place class</label>
        <select className="in" id="pc" value={filter.cls} onChange={(e) => setFilter({ ...filter, cls: e.target.value })}>
          <option value="">every class</option>
          {CLASS_ORDER.map((k) => (
            <option key={k} value={k}>{classLabel(k, cc)}</option>
          ))}
        </select>
        {filter.place ? (
          <span className="chip">
            place: {filter.place}
            <button type="button" aria-label={`Remove the place filter ${filter.place}`} onClick={() => setFilter({ ...filter, place: "" })}>×</button>
          </span>
        ) : null}
        <span className="note inline" role="status">
          {current ? `${fmt(current.rows.length)} shown here of ${fmt(current.total)} in ${scopeName}, best pre-score first` : ""}
        </span>
      </div>
      <div className={selected !== null ? "tw withpanel" : "tw"}>
        <div className="twmain">
          {error && !current ? (
            <Failed what="The postings" error={error} onRetry={() => setTick((n) => n + 1)} />
          ) : !current ? (
            <Skeleton rows={8} label="Reading the postings" />
          ) : current.rows.length === 0 ? (
            <Empty>
              {filtered ? "No posting in this scope matches. Clear a filter, or widen the scope above." : "No open posting in this scope yet. The night shift reads the feeds, and they appear here."}
            </Empty>
          ) : (
            <>
              <table className="t stack postings">
                <caption className="sr">Open postings in {scopeName}, best pre-score first. Select a posting for the whole reasoning.</caption>
                <thead>
                  <tr>
                    <th scope="col" className="num">Pre-score</th>
                    <th scope="col">Posting</th>
                    <th scope="col">Place</th>
                    <th scope="col">Class</th>
                    <th scope="col">Feed</th>
                    <th scope="col">First seen</th>
                    <th scope="col" className="num">golem</th>
                  </tr>
                </thead>
                <tbody>
                  {current.rows.map((p) => (
                    <tr key={p.id} className={selected === p.id ? "click sel" : "click"} onClick={(e) => !(e.target instanceof Element && e.target.closest("a")) && onOpen(p.id)}>
                      <td data-label="Pre-score" className="num"><b>{p.prescore}</b></td>
                      <td data-label="Posting" className="first">
                        <a className="nm rowlink" href={hrefOf(p.id)} aria-current={selected === p.id ? "true" : undefined}>{p.title}</a>
                        <div className="sm">{p.company}</div>
                      </td>
                      <td data-label="Place" className="trim">{p.place || <span className="sm">–</span>}</td>
                      <td data-label="Class"><span className={["near", "rok", "cz"].includes(p.cls) ? "cls hit" : "cls"}>{classLabel(p.cls, cc)}</span></td>
                      <td data-label="Feed" className="sm">{p.feedName}</td>
                      <td data-label="First seen" className="sm">{dayLabel(p.firstSeen)}</td>
                      <td data-label="golem" className="num">{p.golem ? <a href={todayMatchHash(p.id)} aria-label={`golem scored ${p.golem.score}: open this match on Today`}>{p.golem.score}</a> : <span className="sm">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {current.next ? (
                <button type="button" className="gbtn more" onClick={loadMore} aria-busy={more || undefined}>
                  {more ? "Reading…" : `More (${fmt(current.total - current.rows.length)} left)`}
                </button>
              ) : null}
              {error ? <p className="srcmsg bad" role="alert">The next page did not load: {error}. Try again.</p> : null}
            </>
          )}
        </div>
        {selected !== null ? <PostingPanel id={selected} cc={cc} onClose={onClose} /> : null}
      </div>
    </>
  );
}

// ---- one posting's reasoning ---------------------------------------------------------------------------------------

const STEPS = [
  { key: "feed", name: "The feed's own fields", off: "none given" },
  { key: "gazetteer", name: "The gazetteer", off: "no city found" },
  { key: "remote", name: "The remote wording", off: "nothing it knows" },
] as const;

/** The title with the words that earned its pre-score marked. */
function Marked({ title, words }: { title: string; words: string[] }) {
  if (!words.length) return <>{title}</>;
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = title.split(new RegExp(`(${esc.join("|")})`, "i"));
  return (
    <>
      {parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

function PostingPanel({ id, cc, onClose }: { id: number; cc: string; onClose: () => void }) {
  const load = useLoad(() => getReasoning(id), String(id));
  const p = load.data;
  return (
    <Panel label={p ? `${p.title}, the whole reasoning` : "A posting"} onClose={onClose}>
      {load.error && !p ? (
        /^no such posting/.test(load.error) ? (
          <Empty>This posting is not there any more, or it is not yours to see.</Empty>
        ) : (
          <Failed what="This posting" error={load.error} onRetry={load.reload} />
        )
      ) : !p ? (
        <Skeleton rows={8} label="Reading the posting" />
      ) : (
        <Reasons p={p} cc={cc} />
      )}
    </Panel>
  );
}

function Reasons({ p, cc }: { p: Reasoning; cc: string }) {
  const { place, prescore: pre, life } = p;
  const decided = STEPS.findIndex((s) => s.key === place.step);
  const stepText = (i: number): ReactNode => {
    if (!place.step) return "not classified yet";
    const s = STEPS[i];
    if (!s) return "";
    if (place.step === "none") return s.off;
    if (i < decided) return s.off;
    if (i > decided) return "not needed";
    return place.step === "feed" ? `city and country given → ${place.label}` : `“${place.said}” → ${place.label}`;
  };
  const role = pre.role ?? "";
  return (
    <>
      <h2 tabIndex={-1}>{p.title}</h2>
      <div className="s">
        {p.company} · {p.feedName}
        {p.url ? <> · <a href={p.url} target="_blank" rel="noopener noreferrer">the original ↗<span className="sr"> (opens in a new tab)</span></a></> : null}
        {p.own ? <> · <span className="cls">your find</span></> : null}
      </div>
      <h3>How the place was read</h3>
      <dl className="kv one">
        <dt>the feed said</dt>
        <dd><code>{place.said || "(nothing)"}</code></dd>
      </dl>
      <ol className="trace">
        {STEPS.map((s, i) => (
          <li key={s.key} className={place.step === s.key ? "on" : ""} aria-current={place.step === s.key ? "step" : undefined}>
            {s.name}
            <small>{stepText(i)}</small>
          </li>
        ))}
        <li className={place.step === "none" ? "on" : ""}>
          Class
          <small>
            {classLabel(place.cls, cc)}
            {place.km !== null ? ` · ${fmt(place.km)} km from home` : ""}
            {place.cls === "unk" ? " · kept as written, golem reads these later" : ""}
          </small>
        </li>
      </ol>
      {place.unread.length ? <p className="p soft">Not read: {place.unread.map((u) => `“${u}”`).join(", ")}.</p> : null}
      <h3>Pre-score</h3>
      <p className="p">
        <Marked title={p.title} words={pre.words} />
        <br />
        <span className="sm soft">
          {pre.by === "none" ? (
            <>no word of the title matches a role you want → <b>{pre.score}</b>, below {pre.kindMin}: golem will not score it</>
          ) : pre.candidate ? (
            <>
              {pre.by === "role" ? <>holds every word of “{role}”, one of your roles</> : <>holds a word that marks your kind of work</>}
              {pre.adjust.length ? ` (${pre.adjust.join(", ")})` : ""} → <b>{pre.score}</b>, a candidate for golem
            </>
          ) : (
            <>
              {pre.adjust.length ? `${pre.adjust.join(", ")}, ` : ""}→ <b>{pre.score}</b>, below {pre.kindMin}: golem will not score it
            </>
          )}
        </span>
      </p>
      <h3>Life</h3>
      <dl className="kv">
        <dt>first seen</dt>
        <dd>{dayLabel(life.firstSeen)}</dd>
        <dt>last seen</dt>
        <dd>{life.ageHours < 30 ? "last night" : dayLabel(life.lastSeen)}</dd>
        <dt>closes</dt>
        <dd>{life.open ? `after ${life.closeAfter} reads in a row without it${life.missed ? ` (missed ${life.missed} so far)` : ""}` : `closed ${dayLabel(life.closedAt ?? life.lastSeen)}`}</dd>
        <dt>duplicates</dt>
        <dd>
          {p.duplicates.length || p.alsoOn.length ? (
            <>
              {p.duplicates.map((d) => (
                <div key={d.feed + d.firstSeen}>also on {d.name}, same company + title + place; that copy was dropped</div>
              ))}
              {p.alsoOn.map((a) => (
                <div key={a.feed}>also found on {a.name}</div>
              ))}
            </>
          ) : (
            "none found"
          )}
        </dd>
      </dl>
      <h3>golem</h3>
      <p className="p">
        {p.golem ? (
          <>
            Scored <b>{p.golem.score}</b> ({p.golem.verdict}){p.golem.stale ? ", on an older profile" : ""}. <a href={todayMatchHash(p.id)}>Open this match on Today</a>
          </>
        ) : pre.candidate ? (
          "Not scored yet: a candidate for tonight."
        ) : (
          "Will not be scored: the title does not match a role you want."
        )}
      </p>
    </>
  );
}

// ---- places not read -----------------------------------------------------------------------------------------------------

export function PlacesTab({ hrefOfPlace }: { hrefOfPlace: (text: string) => string }) {
  const load = useLoad(() => getPlaces(50), "places");
  const d = load.data;
  if (load.error && !d) return <Failed what="The places" error={load.error} onRetry={load.reload} />;
  if (!d) return <Skeleton rows={6} label="Reading the places" />;
  const bars = (rows: { text: string; n: number }[], link: boolean) => {
    const max = Math.max(1, rows[0]?.n ?? 1);
    return (
      <ul className="bars">
        {rows.map((r) => (
          <li key={r.text}>
            {link && r.text !== "(no place given)" ? (
              <a className="pl" href={hrefOfPlace(r.text)} title={`Show the ${fmt(r.n)} postings whose place reads “${r.text}”`}>
                <code>{r.text}</code>
              </a>
            ) : (
              <span className="pl"><code>{r.text}</code></span>
            )}
            <span className="bb" aria-hidden="true"><span style={{ width: `${(r.n / max) * 100}%` }} /></span>
            <span className="n">{fmt(r.n)}<span className="sr"> postings</span></span>
          </li>
        ))}
      </ul>
    );
  };
  return (
    <div className="grid2 even">
      <section className="card" aria-labelledby="pl-unread">
        <h2 className="ct" id="pl-unread">
          Places it could not read<span className="r">{fmt(d.unread.distinct)} strings · {fmt(d.unread.postings)} postings</span>
        </h2>
        {d.unread.strings.length ? bars(d.unread.strings, true) : <p className="p soft">Every place was read. Nothing is waiting here.</p>}
        <p className="note">Not a city in the gazetteer and no remote wording. Kept as written; these postings show only under &ldquo;anywhere&rdquo;. golem will read these strings in a later step.</p>
      </section>
      <section className="card" aria-labelledby="pl-unclear">
        <h2 className="ct" id="pl-unclear">
          Remote, but unclear who may apply<span className="r">{fmt(d.unclear.postings)} postings</span>
        </h2>
        {d.unclear.strings.length ? bars(d.unclear.strings, true) : <p className="p soft">No remote posting leaves this open.</p>}
        <p className="note">The place says remote without saying from where. They show only under &ldquo;anywhere&rdquo;, and the match says &ldquo;check who may apply&rdquo;.</p>
      </section>
    </div>
  );
}
