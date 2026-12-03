import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { followBoard, getCompanies, resolveCompany, unfollowCompany, type BoardFound, type CompanyRow, type Resolved, type Scope } from "./sources-api.ts";
import { Employers } from "./sources-employers.tsx";
import { Empty, Failed, fmt, Skeleton, useLoad, whenWords } from "./sources-ui.tsx";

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
    followBoard(name, r.feed, r.slug, r.boards).then(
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
            {found.boards && found.boards.length > 1 ? ` It has ${found.boards.length} boards; Follow takes all of them.` : ""}
            {found.did ? ` (${found.did[0]?.toUpperCase()}${found.did.slice(1)}.)` : ""}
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
