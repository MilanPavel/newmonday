import { CompanyLogo } from "./company-logo.tsx";
import { forwardRef, useEffect, useState, type ReactNode } from "react";
import { dismissMatch, fetchMatch, markSeen, moveToPipeline, restoreMatch, type MatchDetail } from "./api.ts";
import { ageWords, CLASS_WORDS, message } from "./words.ts";

type Loaded = { id: number; match: MatchDetail } | { id: number; error: string };

/** "posted 3 d ago", "posted today", or that the feed gives no date: one sentence for the head of a drawer. */
export const postedWords = (ageDays: number | null): string => (ageDays === null ? "posted on a date the feed does not give" : `posted ${ageWords(ageDays)}${ageDays === 0 ? "" : " ago"}`);

/** The posting's text as plain text, with the note that it is data, and the link to the original. Shared by the drawers of a scored and of an unscored posting. */
export function PostingText({ text, url }: { text: string; url: string | null }) {
  return (
    <>
      <h3>The posting</h3>
      <details open={Boolean(text)}>
        <summary>Read the posting&apos;s text</summary>
        {text ? <pre>{text}</pre> : <p className="t-faint t-nodoc">newMonday has no text for this posting.</p>}
      </details>
      {text ? <p className="t-dnote">Plain text, as the feed gave it. golem is told to treat it as data, never as instructions.</p> : null}
      {url ? (
        <p className="t-orig">
          <a href={url} target="_blank" rel="noopener noreferrer">
            Open the original ↗
          </a>
        </p>
      ) : null}
    </>
  );
}

type Props = {
  id: number;
  /** What the row said of the match, for the dialog's name while the detail loads. */
  hint: string;
  onClose: () => void;
  /** The match left the list (moved, sent away, brought back): the page reads the list again and says what happened. */
  onActed: (what: "pipeline" | "dismissed" | "restored") => void;
  /** The match was opened: the page drops its blue dot. */
  onSeen: (id: number) => void;
  /** Score this one posting again. Rejects with a sentence when it cannot. */
  onRescore: (id: number) => Promise<void>;
  /** What goes at the top of the panel's body (the Remote facts of a remote job). */
  top?: ReactNode;
};

/**
 * One match, in a panel over the map (list + map, map), at the side of the list (list), or as a full-screen sheet on a phone.
 * It holds everything a match has: why it fits, what is missing, where it is, the posting's text, the actions and the original link.
 * The panel takes focus when it opens; Escape and the close button close it (the page returns focus to the row).
 */
export const MatchDrawer = forwardRef<HTMLDivElement, Props>(function MatchDrawer({ id, hint, onClose, onActed, onSeen, onRescore, top }, ref) {
  const [state, setState] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rescoring, setRescoring] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchMatch(id).then(
      (match) => {
        if (!alive) return;
        setState({ id, match });
        // Opening a match is what takes its dot away; the match reads fine if this one call fails.
        if (!match.seen) markSeen(id).then(() => alive && onSeen(id), () => undefined);
      },
      (e: unknown) => alive && setState({ id, error: message(e) }),
    );
    return () => {
      alive = false;
    };
    // A new id is a new match; the page's callbacks change on every render and are not a reason to read it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const act = (what: () => Promise<unknown>, done: "pipeline" | "dismissed" | "restored") => {
    setError(null);
    what().then(
      () => onActed(done),
      (e: unknown) => setError(message(e)),
    );
  };
  const rescore = () => {
    setError(null);
    setRescoring(true);
    onRescore(id).then(
      () => setRescoring(false),
      (e: unknown) => {
        setRescoring(false);
        setError(message(e));
      },
    );
  };

  const loaded = state && state.id === id ? state : null;
  const m = loaded && "match" in loaded ? loaded.match : null;
  const close = (
    <button type="button" className="t-close" aria-label="Close the match" onClick={onClose}>
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2 2l8 8M10 2l-8 8" />
      </svg>
    </button>
  );

  return (
    <div className="t-drawer" role="dialog" aria-modal="false" aria-label={m ? `${m.title}, ${m.company}` : hint} tabIndex={-1} ref={ref}>
      {!loaded ? (
        <div className="t-dloading" role="status" aria-busy="true">
          {close}
          <p className="t-dhint">{hint}</p>
          <p className="t-faint">Reading the match…</p>
        </div>
      ) : "error" in loaded ? (
        <div className="t-dloading">
          {close}
          <p className="t-dhint">{hint}</p>
          <p className="t-err" role="alert">
            {loaded.error}
          </p>
          <p className="t-faint">The match could not be read. Close this panel and open it again.</p>
        </div>
      ) : (
        <>
          <header className="t-dh">
            {close}
            <div className="t-dtitle">
              <h2>{m!.title}</h2>
              <p className="t-ds">
                <CompanyLogo name={m!.company} big />
                {m!.company}
                {m!.place ? ` · ${m!.place}` : ""} · {postedWords(m!.ageDays)}
              </p>
            </div>
            <div className={`t-big ${m!.verdict}`} role="group" aria-label={`Score ${m!.score} of 100, ${m!.verdict}`}>
              <b>{m!.score}</b>
              <small>{m!.verdict}</small>
            </div>
            <div className="t-acts">
              {m!.state === "dismissed" ? (
                <button type="button" className="t-btn p" onClick={() => act(() => restoreMatch(m!.posting), "restored")}>
                  Bring it back
                </button>
              ) : (
                <>
                  <a className="t-btn p" href={`#studio/${m!.posting}`}>
                    Prepare application
                  </a>
                  <button type="button" className="t-btn" onClick={() => act(() => moveToPipeline(m!.posting), "pipeline")}>
                    To pipeline
                  </button>
                  <button type="button" className="t-btn g" onClick={() => act(() => dismissMatch(m!.posting), "dismissed")}>
                    Not for me
                  </button>
                </>
              )}
            </div>
            {error ? (
              <p className="t-err t-wide" role="alert">
                {error}
              </p>
            ) : null}
          </header>
          <div className="t-db">
            {top}
            {m!.adClosed || m!.stale || !m!.hadText ? (
              <div className="t-flags">
                {m!.adClosed ? (
                  <p className="t-flag warn">
                    <b>ad closed</b> <span>the feed no longer lists it; the posting may be gone</span>
                  </p>
                ) : null}
                {m!.stale ? (
                  <p className="t-flag warn">
                    <b>old score</b> <span>your profile changed since golem read this.</span>{" "}
                    <button type="button" className="t-tlink" aria-busy={rescoring} onClick={rescore}>
                      {rescoring ? "scoring again…" : "score again"}
                    </button>
                  </p>
                ) : null}
                {!m!.hadText ? (
                  <p className="t-flag warn">
                    <b>title only</b> <span>no text could be had, so golem scored the title, company and place only</span>
                  </p>
                ) : null}
              </div>
            ) : null}
            <h3>Why it fits</h3>
            {m!.reasons.length ? (
              <ul className="t-why">
                {m!.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="t-faint">golem gave no reasons.</p>
            )}
            <h3>What is missing</h3>
            {m!.gaps.length ? (
              <ul className="t-why miss">
                {m!.gaps.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            ) : (
              <p className="t-faint">golem found no gaps.</p>
            )}
            <h3>Where</h3>
            <p className="t-where">
              <span>
                <b>{m!.place || "no place given"}</b>
              </span>
              <span>{CLASS_WORDS[m!.cls] ?? m!.cls}</span>
              {m!.approx ? <span>place is approximate</span> : null}
              <span>
                from <b>{m!.sourceName}</b>
                {m!.alsoOn.length ? `, also on ${m!.alsoOn.map((a) => a.name).join(", ")}` : ""}
              </span>
            </p>
            <PostingText text={m!.text} url={m!.url} />
          </div>
        </>
      )}
    </div>
  );
});
