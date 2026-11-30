import { useEffect, useState, type FormEvent } from "react";
import { fetchPostings, fetchSources, followCompany, SCOPES, type Counted, type FeedRow, type FollowResult, type PostingRow, type Scope, type Sources, type Stats } from "./api.ts";

const fmt = (n: number) => n.toLocaleString("en");
const city = (place: string) => place.split(",")[0] ?? place;

/** What each scope lets through, in the words of the screen. */
const scopeWords = (scope: Scope, home: string): string =>
  ({
    near: `near ${city(home)}, or remote and open to people here`,
    country: "in your country, or remote and open to people here",
    europe: "in Europe, or remote and open to people here",
    anywhere: "anywhere at all",
  })[scope];

const GROUPS: Record<string, string> = { boards: "company boards", remote: "remote boards" };

function Funnel({ s }: { s: Sources }) {
  const f = s.funnel;
  const steps: [number | null, string][] = [
    [f.read, "postings open in all feeds"],
    [f.inScope, scopeWords(s.scope, s.home.place)],
    [f.yourKind, "your kind of role (title keywords)"],
    [f.strong, "strong title match"],
    [null, "→ golem reads and scores these"],
  ];
  const top = Math.log10(f.read + 1) || 1;
  return (
    <div className="card">
      <h2 className="ptitle">The funnel, this run</h2>
      {steps.map(([n, label]) => (
        <div className={n === null ? "fbar last" : "fbar"} key={label}>
          <i style={{ width: `${n === null ? 8 : Math.max(8, (Math.log10(n + 1) / top) * 100)}%` }}>
            {n === null ? null : <b>{fmt(n)}</b>} {label}
          </i>
        </div>
      ))}
      <span className="cmt">// plain filtering, and free. a model reads only the last bar, in a later step.</span>
    </div>
  );
}

function Follow({ onFollowed }: { onFollowed: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FollowResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    followCompany(name.trim()).then(
      (r) => {
        setResult(r);
        setBusy(false);
        if (r.found) onFollowed();
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };
  return (
    <div className="card">
      <h2 className="ptitle">Follow a company</h2>
      <form className="row" onSubmit={submit}>
        <input className="inp" aria-label="Company name" placeholder="Pure Storage" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Looking…" : "Follow"}
        </button>
      </form>
      <p className="cmt">tries the name on each company feed and keeps the one that answers</p>
      {error ? <p className="steps bad">{error}</p> : null}
      {result ? (
        <ul className="steps">
          {result.steps.map((st) => (
            <li key={st.text} className={st.ok ? "ok" : "bad"}>
              <i>{st.ok ? "✓" : "✗"}</i> {st.text}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Tags({ items }: { items: Counted[] }) {
  return (
    <div className="tags">
      {items.map((x) => (
        <span className="tag" key={x.text} title={`${x.n} postings`}>
          {x.text}
        </span>
      ))}
    </div>
  );
}

function Unread({ s }: { s: Sources }) {
  return (
    <div className="card">
      <h2 className="ptitle">Place strings code could not read</h2>
      <p className="muted">
        <b>{fmt(s.unread.distinct)}</b> distinct strings in {fmt(s.unread.postings)} postings, and <b>{fmt(s.unclear.postings)}</b> remote postings that do not say who may apply. They are kept as written; a small model
        reads each string once, in a later step.
      </p>
      <Tags items={[...s.unread.examples.slice(0, 10), ...s.unclear.examples.slice(0, 4)]} />
    </div>
  );
}

/** "5 h ago", "2 days ago". */
const ago = (hours: number): string => (hours < 1 ? "under an hour ago" : hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`);

function status(f: FeedRow): string {
  if (!f.lastRun) return "not read yet";
  if (f.lastRun.error && f.lastRun.answered === 0) return `failed: ${f.lastRun.error}`;
  if (f.group === "boards") return `${f.lastRun.answered}/${f.lastRun.asked} answered${f.lastRun.error ? ", some failed" : ""}`;
  return "ok";
}

function FeedTable({ s }: { s: Sources }) {
  const place = city(s.home.place);
  return (
    <div className="card flush">
      <table className="tbl">
        <thead>
          <tr>
            <th>feed</th>
            <th className="n">companies</th>
            <th className="n">read</th>
            <th className="n">near {place}</th>
            <th className="n">remote, open to you</th>
            <th className="n">rest of country</th>
            <th className="n">remote, unclear</th>
            <th title="the last read the feed answered">last good read</th>
            <th className="n" title="ads first seen and ads closed since the last night read">added / closed</th>
            <th>last run</th>
          </tr>
        </thead>
        <tbody>
          {s.feeds.flatMap((f, i) => {
            const rows = [];
            if (f.group !== s.feeds[i - 1]?.group) {
              rows.push(
                <tr className="grp" key={`g-${f.group}`}>
                  <td colSpan={10}>{GROUPS[f.group] ?? f.group}</td>
                </tr>,
              );
            }
            rows.push(
              <tr key={f.feed}>
                <td>{f.name}</td>
                <td className="n">{f.group === "boards" ? `${f.companies} of ${f.followed}` : "–"}</td>
                <td className="n">{fmt(f.read)}</td>
                <td className="n k">{fmt(f.near)}</td>
                <td className="n k">{fmt(f.rok)}</td>
                <td className="n">{fmt(f.cz)}</td>
                <td className="n">{fmt(f.run)}</td>
                <td className="faint" title={f.lastGoodAt ?? undefined}>
                  {f.ageHours === null ? "never" : ago(f.ageHours)}
                </td>
                <td className="n">{f.lastGoodAt ? `+${fmt(f.added)} / −${fmt(f.closed)}` : "–"}</td>
                <td className={f.lastRun?.error ? "faint err" : "faint"}>
                  {status(f)}
                  {f.warning ? (
                    <span className="tag warn" role="status">
                      {f.warning}
                    </span>
                  ) : null}
                </td>
              </tr>,
            );
            return rows;
          })}
        </tbody>
      </table>
    </div>
  );
}

function Raw({ scope, reload }: { scope: Scope; reload: number }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState<{ key: string; total: number; rows: PostingRow[]; next: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const key = `${scope}|${q}|${reload}`;
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      fetchPostings({ q, scope }).then(
        (p) => alive && (setFailed(null), setPage({ key, total: p.total, rows: p.postings, next: p.next })),
        (e: unknown) => alive && setFailed(e instanceof Error ? e.message : String(e)),
      );
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [key, q, scope]);
  const more = () => {
    if (!page?.next) return;
    fetchPostings({ q, scope, after: page.next }).then(
      (p) => setPage((old) => (old && old.key === key ? { ...old, rows: [...old.rows, ...p.postings], next: p.next } : old)),
      (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)),
    );
  };
  const rows = page?.rows ?? [];
  return (
    <div className="card">
      <div className="row head">
        <h2 className="ptitle grow">
          Raw postings{page ? ` · ${fmt(page.total)} in scope` : ""}
          {q ? ` matching “${q}”` : ""}
        </h2>
        <input className="inp narrow" aria-label="Search postings" placeholder="grep title or company…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className="cmt">pre is a keyword pre-score from the title. it is a filter for what golem scores later, not a fit score.</p>
      {failed ? <p className="steps bad">{failed}</p> : null}
      <div className="feedwrap">
        <table className="tbl">
          <thead>
            <tr>
              <th className="n" title="keyword pre-score from the title, 0 to about 100">
                pre
              </th>
              <th>title</th>
              <th>company</th>
              <th>place</th>
              <th>feed</th>
              <th>posted</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="n k">{r.prescore || "·"}</td>
                <td>
                  <a href={r.url} target="_blank" rel="noopener noreferrer">
                    {r.title}
                  </a>
                </td>
                <td>{r.company}</td>
                <td>{r.place}</td>
                <td className="faint">{r.feed}</td>
                <td className="faint">{r.postedAt ?? ""}</td>
              </tr>
            ))}
            {page && !rows.length ? (
              <tr>
                <td colSpan={6} className="faint">
                  Nothing in this scope{q ? " matches" : " yet"}.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {page?.next ? (
        <button className="btn" type="button" onClick={more}>
          Show more
        </button>
      ) : null}
    </div>
  );
}

/** The Sources screen: what each feed gave, the funnel to the roles worth reading, the raw postings with links. */
/** The numbers that left the header: what was read, how much is in the area, how much is your kind. */
function Counters({ stats }: { stats: Stats }) {
  const tiles: [string, number][] = [
    ["read", stats.read],
    ["in area", stats.inArea],
    ["your kind", stats.yourKind],
    ["feeds", stats.feeds],
  ];
  return (
    <section className="card" aria-labelledby="counters-h">
      <h2 className="ptitle" id="counters-h">
        What was read
      </h2>
      <dl className="tiles">
        {tiles.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{fmt(n)}</dd>
          </div>
        ))}
      </dl>
      <p className="note">{stats.read > 0 ? `${fmt(stats.read)} ads from ${fmt(stats.feeds)} feeds` : "Waiting for the first sweep."}</p>
    </section>
  );
}

export function SourcesScreen({ stats }: { stats: Stats }) {
  const [scope, setScope] = useState<Scope | null>(null);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<Sources | null>(null);
  const [failed, setFailed] = useState(false);
  const wanted = scope ?? data?.scope ?? "near";
  useEffect(() => {
    let alive = true;
    fetchSources(scope).then(
      (s) => alive && (setFailed(false), setData(s)),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [scope, reload]);

  if (failed && !data) return <p className="cmt">The server did not answer. Start it with `just run`.</p>;
  if (!data) return <p className="cmt">Reading…</p>;
  const s = data;
  return (
    <>
      <p className="sub">
        Home base <b>{s.home.place}</b>
        {s.home.isDefault ? " (the default, until you tell newmonday who you are)" : ""}, within {s.home.radiusKm} km.
      </p>
      <Counters stats={stats} />
      <div className="scope" role="group" aria-label="Scope">
        {SCOPES.map((o) => (
          <button key={o.key} type="button" className={o.key === wanted ? "on" : undefined} aria-pressed={o.key === wanted} onClick={() => setScope(o.key)}>
            {o.label}
          </button>
        ))}
      </div>
      {s.lastRun ? <p className="cmt">{s.fresh}</p> : null}
      {!s.lastRun ? <p className="hidnote">No run yet. Run `just ingest` to read the feeds; this page then shows what each gave.</p> : null}
      <div className="pgrid">
        <Funnel s={s} />
        <div className="col">
          <Follow onFollowed={() => setReload((n) => n + 1)} />
          <Unread s={s} />
        </div>
      </div>
      <FeedTable s={s} />
      <Raw scope={wanted} reload={reload} />
    </>
  );
}
