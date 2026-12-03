import { forwardRef, useEffect, useState, type ReactNode } from "react";
import { dismissMatch, fetchPosting, moveToPipeline, restoreMatch, type AreaPosting, type PostingDetail } from "./api.ts";
import { PostingText, postedWords } from "./match-drawer.tsx";
import { estimateWord } from "./map-data.ts";
import { message } from "./words.ts";

const SOURCES: Record<string, string> = { text: "posting text", site: "company site", osm: "OpenStreetMap", wikidata: "headquarters (Wikidata)", register: "registered seat", page: "company page", hand: "typed by you" };

type Props = {
  row: AreaPosting;
  /** golem is scoring it now. */
  working: boolean;
  onClose: () => void;
  /** Score this one posting. Rejects with a sentence when it cannot. */
  onScore: (id: number) => Promise<void>;
  /** The person sent it to the pipeline or away, or brought it back. */
  onActed: (what: "pipeline" | "dismissed" | "restored") => void;
  /** What goes at the top of the panel's body (the Remote facts of a remote job). */
  top?: ReactNode;
};

/** The place of a posting in words: its address kind, or "city only". Anything the page does not know reads as city only. */
export const placeWords = (p: AreaPosting): string => (p.remote ? "Remote" : p.approx ? `${p.city} (place is approximate)` : p.hasAddress ? `${p.city} (address known)` : p.placeHow === "district" ? `${p.city} (district)` : `${p.city} (city only)`);

/** A posting that has no score yet: what the quick estimate says, and one button to have golem score it. */
export const UnscoredDrawer = forwardRef<HTMLDivElement, Props>(function UnscoredDrawer({ row, working, onClose, onScore, onActed, top }, ref) {
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [detail, setDetail] = useState<{ id: number; posting: PostingDetail } | { id: number; error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    fetchPosting(row.id).then(
      (posting) => alive && setDetail({ id: row.id, posting }),
      (e: unknown) => alive && setDetail({ id: row.id, error: message(e) }),
    );
    return () => {
      alive = false;
    };
  }, [row.id]);
  const read = detail && detail.id === row.id ? detail : null;
  const posting = read && "posting" in read ? read.posting : null;
  const score = () => {
    setError(null);
    setStarting(true);
    onScore(row.id).then(
      () => setStarting(false),
      (e: unknown) => {
        setStarting(false);
        setError(message(e));
      },
    );
  };
  const act = (what: () => Promise<unknown>, done: "pipeline" | "dismissed" | "restored") => {
    setError(null);
    what().then(
      () => onActed(done),
      (e: unknown) => setError(message(e)),
    );
  };
  const busy = working || starting;
  const dismissed = posting?.dismissed === true;
  const from = row.placeSource ? (SOURCES[row.placeSource] ?? null) : null;
  return (
    <div className="t-drawer" role="dialog" aria-modal="false" aria-label={`${row.title}, ${row.company}`} tabIndex={-1} ref={ref}>
      <header className="t-dh">
        <button type="button" className="t-close" aria-label="Close the match" onClick={onClose}>
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2 2l8 8M10 2l-8 8" />
          </svg>
        </button>
        <div className="t-dtitle">
          <h2>{row.title}</h2>
          <p className="t-ds">
            {row.company}
            {row.city ? ` · ${row.city}` : ""}
            {posting ? ` · ${postedWords(posting.ageDays)}` : ""}
          </p>
        </div>
        <div className="t-big none" role="group" aria-label={`Not scored, the quick estimate says ${estimateWord(row.estimate)}`}>
          <b>–</b>
          <small>{estimateWord(row.estimate)}</small>
        </div>
        <div className="t-acts">
          {dismissed ? (
            <button type="button" className="t-btn p" onClick={() => act(() => restoreMatch(row.id), "restored")}>
              Bring it back
            </button>
          ) : (
            <>
              <button type="button" className="t-btn p" aria-busy={busy} onClick={score}>
                {busy ? "Scoring…" : "Score this posting"}
              </button>
              <button type="button" className="t-btn" onClick={() => act(() => moveToPipeline(row.id), "pipeline")}>
                To pipeline
              </button>
              <button type="button" className="t-btn g" onClick={() => act(() => dismissMatch(row.id), "dismissed")}>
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
        <p className="t-flag">
          <b>Not scored yet.</b> <span>The quick estimate says “{estimateWord(row.estimate)}”: made by code from the title and your skills, without the model. golem has not read this posting.</span>
        </p>
        <h3>Where</h3>
        <p className="t-where">
          <span>
            <b>{placeWords(row)}</b>
          </span>
          {row.distanceKm !== null ? <span>{row.distanceKm} km from home</span> : null}
          {from ? <span>address from {from}</span> : null}
        </p>
        {posting ? (
          <p className="t-where">
            <span>
              from <b>{posting.sourceName}</b>
            </span>
          </p>
        ) : null}
        {!read ? (
          <p className="t-faint" role="status" aria-busy="true">
            Reading the posting…
          </p>
        ) : posting ? (
          <PostingText text={posting.text} url={posting.url} />
        ) : (
          <p className="t-err" role="alert">
            {"error" in read ? read.error : ""} The posting could not be read. Close this panel and open it again.
          </p>
        )}
      </div>
    </div>
  );
});
