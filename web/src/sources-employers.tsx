import { useEffect, useState, type FormEvent } from "react";
import { followSuggested, getEmployers, hideSuggested, putEmployers, type Employers } from "./sources-api.ts";
import { fmt } from "./sources-ui.tsx";

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const STATE_WORDS = { running: "running", paused: "paused", off: "off" } as const;

/**
 * Employers newMonday looks for by itself (22.29.2): a status line for the background worker, the companies it suggests (follow or hide), and how many
 * companies hire on systems the app cannot read yet, so the next reader can be chosen. `onFollowed` reloads the followed list below.
 */
export function Employers({ onFollowed }: { onFollowed: () => void }) {
  const [data, setData] = useState<Employers | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = (): void => {
    void getEmployers().then(
      (d) => setData(d && d.status && d.progress && Array.isArray(d.suggested) ? d : null),
      (e: unknown) => setNote({ ok: false, text: `The suggestions could not be read: ${said(e)}.` }),
    );
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);
  const act = async (key: string, name: string, what: "follow" | "hide"): Promise<void> => {
    setBusy(key);
    try {
      if (what === "follow") {
        await followSuggested(key);
        setNote({ ok: true, text: `${name} is followed. Its jobs are being read now; they show up here in a minute.` });
        onFollowed();
      } else {
        await hideSuggested(key);
        setNote({ ok: true, text: `${name} is hidden and will not be suggested again.` });
      }
      load();
    } catch (e) {
      setNote({ ok: false, text: `${name} was not ${what === "follow" ? "followed" : "hidden"}: ${said(e)}.` });
    }
    setBusy(null);
  };
  const change = async (what: { paused?: boolean; cap?: number }): Promise<void> => {
    try {
      await putEmployers(what);
      if (what.cap !== undefined) setCap("");
      load();
    } catch (e) {
      setNote({ ok: false, text: said(e) });
    }
  };
  const saveCap = (e: FormEvent): void => {
    e.preventDefault();
    const n = Number(cap);
    if (cap.trim() === "" || !Number.isInteger(n) || n < 0) return setNote({ ok: false, text: "The daily cap is a whole number, 0 or more. 0 turns the search off." });
    void change({ cap: n });
  };
  if (!data) return note ? <p className="srcmsg bad" role="alert">{note.text}</p> : null;
  const { status: st, suggested, unread, progress: pr } = data;
  return (
    <section className="emp" aria-label="Employers newMonday found by itself">
      <div className="emp-status" role="status">
        <b>Looking for employers</b> · {STATE_WORDS[st.state]}
        {st.why ? ` (${st.why})` : ""}
        {st.current ? ` · now: ${st.current.company}` : ""}
        <button type="button" className="gbtn small" onClick={() => void change({ paused: !st.paused })}>
          {st.paused ? "resume" : "pause"}
        </button>
        <form className="emp-cap" onSubmit={saveCap}>
          <input type="number" min={0} step={1} inputMode="numeric" value={cap} placeholder={String(st.cap)} onChange={(e) => setCap(e.target.value)} aria-label="Companies a day, 0 turns it off" />
          <button type="submit" className="gbtn small">
            save
          </button>
        </form>
      </div>
      <ul className="emp-numbers" aria-label="How the search is going">
        <li>
          <b>{fmt(pr.waiting)}</b> waiting
        </li>
        <li>
          <b>{fmt(pr.triedToday)}</b> tried today, of {fmt(pr.cap)} a day at most
        </li>
        <li>
          <b>{fmt(pr.found)}</b> found
        </li>
        <li>
          <b>{fmt(pr.followed)}</b> followed by newMonday
        </li>
      </ul>
      <p className="note emp-left">{pr.left}</p>
      {note ? (
        <p className={note.ok ? "srcmsg ok" : "srcmsg bad"} role={note.ok ? "status" : "alert"}>
          {note.text}
        </p>
      ) : null}
      <h2 className="emp-h">Suggested{suggested.length ? ` (${fmt(suggested.length)})` : ""}</h2>
      {suggested.length === 0 ? (
        <p className="note">Nothing suggested yet. newMonday asks where companies near you hire, one at a time, and follows the ones with jobs for you by itself; the rest show up here.</p>
      ) : (
        <ul className="emp-list">
          {suggested.slice(0, 50).map((c) => (
            <li key={c.key}>
              <span className="nm">{c.name}</span>
              <span className="sm why">{c.why}</span>
              <span className="sm found">{c.found}</span>
              <span className="act">
                <button type="button" className="pbtn small" disabled={busy === c.key} aria-label={`Follow ${c.name}`} onClick={() => void act(c.key, c.name, "follow")}>
                  Follow
                </button>
                <button type="button" className="gbtn small" disabled={busy === c.key} aria-label={`Hide ${c.name}`} onClick={() => void act(c.key, c.name, "hide")}>
                  Hide
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {suggested.length > 50 ? <p className="note">The best 50 of {fmt(suggested.length)} are shown.</p> : null}
      {unread.length ? (
        <p className="note emp-unread">
          On systems newMonday does not read yet: {unread.map((u) => `${u.label} ${fmt(u.n)}`).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}
