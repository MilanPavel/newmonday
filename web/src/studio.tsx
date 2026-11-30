import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerPreparation,
  ApiError,
  cancelPreparation,
  fetchStudio,
  followPreparation,
  isOpen,
  startPreparation,
  type Draft,
  type PrepStatus,
  type PrepView,
  type StudioInfo,
} from "./api.ts";
import { RunSteps } from "./intake.tsx";
import { ResearcherRefused } from "./researcher.tsx";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** An address from golem is a link only when it is an `http:` or `https:` one. Anything else stays text. */
export function safeHref(address: string): string | null {
  try {
    const u = new URL(address);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "draft";

/** Hand the person a file: the text as `.txt` or `.md`, saved by the browser. */
function saveAs(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copy puts the text on the clipboard and says so, or says it could not. */
function Copy({ text, what }: { text: string; what: string }) {
  const [said, setSaid] = useState<"" | "copied" | "failed">("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    const done = (v: "copied" | "failed") => {
      setSaid(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setSaid(""), 2500);
    };
    if (!navigator.clipboard) return done("failed");
    navigator.clipboard.writeText(text).then(
      () => done("copied"),
      () => done("failed"),
    );
  };
  return (
    <span className="copy">
      <button type="button" className="btn quiet small" onClick={copy} aria-label={`Copy ${what}`}>
        Copy
      </button>
      <span className="faint" role="status">
        {said === "copied" ? "copied" : said === "failed" ? "could not copy" : ""}
      </span>
    </span>
  );
}

function Save({ text, name, what }: { text: string; name: string; what: string }) {
  return (
    <span className="copy">
      <button type="button" className="btn quiet small" onClick={() => saveAs(`${name}.txt`, text, "text/plain")} aria-label={`Save ${what} as a .txt file`}>
        Save .txt
      </button>
      <button type="button" className="btn quiet small" onClick={() => saveAs(`${name}.md`, text, "text/markdown")} aria-label={`Save ${what} as a .md file`}>
        Save .md
      </button>
    </span>
  );
}

type Tab = "cv" | "letter" | "answers" | "research";
const TABS: [Tab, string][] = [
  ["cv", "CV changes"],
  ["letter", "Letter"],
  ["answers", "Answers"],
  ["research", "Research"],
];

function CvPane({ draft, view, final }: { draft: Draft; view: PrepView; final: boolean }) {
  const unplaced = new Set(view.changedCv?.unplaced ?? []);
  return (
    <>
      {draft.cvChanges.length ? (
        <ol className="changes">
          {draft.cvChanges.map((c, i) => (
            <li key={i} className="change">
              <div className="row head">
                <h3 className="grow chead">{c.section || "CV"}</h3>
                {final ? <Copy text={c.after} what={`the change to ${c.section || "the CV"}`} /> : null}
              </div>
              <p className="was">
                <span className="faint">before</span> <del>{c.before}</del>
              </p>
              <p className="now">
                <span className="faint">after</span> <ins>{c.after}</ins>
              </p>
              {c.reason ? <p className="why">// {c.reason}</p> : null}
              {final && unplaced.has(i) ? <p className="hidnote">This change was not found in your stored CV, so it is not in the changed CV below. Apply it by hand.</p> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="faint">golem found nothing to change in your CV.</p>
      )}
      {final && view.changedCv ? (
        <div className="block">
          <div className="row head">
            <h3 className="ptitle grow">Your CV with these changes</h3>
            <Copy text={view.changedCv.text} what="the changed CV" />
            <Save text={view.changedCv.text} name={`cv-${slug(view.company)}`} what="the changed CV" />
          </div>
          <pre className="ptext">{view.changedCv.text}</pre>
          <p className="cmt">// made here from your stored CV, so your contact details are in it. golem never saw them.</p>
        </div>
      ) : null}
    </>
  );
}

function Research({ view, final }: { view: PrepView; final: boolean }) {
  const links = view.links.map((l) => ({ text: l, href: safeHref(l) })).filter((l): l is { text: string; href: string } => l.href !== null);
  return (
    <>
      <div className="row head">
        <h3 className="ptitle grow">What golem found about {view.company || "the company"}</h3>
        {final && view.research ? <Copy text={view.research} what="the research" /> : null}
      </div>
      {view.research ? <p className="research">{view.research}</p> : view.researcher === "refused" ? <p className="faint" role="status"><ResearcherRefused /></p> : <p className="faint">golem gave no research.</p>}
      {links.length ? (
        <>
          <h3 className="ptitle">Sources</h3>
          <ul className="plain">
            {links.map((l) => (
              <li key={l.href}>
                <a href={l.href} target="_blank" rel="noopener noreferrer">
                  {l.text}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="cmt">// from public pages, as golem read them. check what matters before you use it.</p>
    </>
  );
}

/** The draft in four tabs. `final` adds the Copy and Save buttons of a kept draft. */
function DraftTabs({ view, final }: { view: PrepView; final: boolean }) {
  const [tab, setTab] = useState<Tab>("cv");
  const draft = view.draft;
  const id = `studio-${view.id}`;
  return (
    <div className="card studiodoc">
      <div className="tabs" role="tablist" aria-label="The draft">
        {TABS.filter(([key]) => key === "research" || draft).map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`${id}-tab-${key}`} aria-selected={tab === key} aria-controls={`${id}-pane`} tabIndex={tab === key ? 0 : -1} className={tab === key ? "on" : undefined} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="doc" role="tabpanel" id={`${id}-pane`} aria-labelledby={`${id}-tab-${draft ? tab : "research"}`}>
        {!draft || tab === "research" ? (
          <Research view={view} final={final} />
        ) : tab === "cv" ? (
          <CvPane draft={draft} view={view} final={final} />
        ) : tab === "letter" ? (
          <>
            <div className="row head">
              <h3 className="ptitle grow">Letter</h3>
              {final ? <Copy text={draft.letter} what="the letter" /> : null}
              {final ? <Save text={draft.letter} name={`letter-${slug(view.company)}`} what="the letter" /> : null}
            </div>
            <div className="letter">
              {draft.letter.split(/\n{2,}/).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          </>
        ) : draft.answers.length ? (
          <ul className="qas">
            {draft.answers.map((a, i) => (
              <li key={i} className="qa">
                <div className="row head">
                  <b className="grow">{a.question}</b>
                  {final ? <Copy text={a.answer} what={`the answer to ${a.question}`} /> : null}
                </div>
                <p>{a.answer}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="faint">{view.questions.length ? "golem gave no answers." : "You gave no questions, so there are no answers."}</p>
        )}
      </div>
    </div>
  );
}

const STATUS_WORDS: Record<PrepStatus, string> = {
  running: "golem is writing the draft",
  waiting: "the draft waits for you",
  kept: "you kept the draft",
  revised: "you kept the draft after one change",
  dropped: "you dropped the draft",
  failed: "the run failed",
  canceled: "you canceled the run",
};
export const statusWords = (s: PrepStatus): string => STATUS_WORDS[s];

function ReviewBar({ view, busy, onAnswer, onCancel }: { view: PrepView; busy: boolean; onAnswer: (verdict: "approve" | "edit" | "reject", text?: string) => void; onCancel: () => void }) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState("");
  return (
    <div className="card reviewbar" role="region" aria-label="Your answer">
      <p className="lede">
        <b>Check the draft.</b> Nothing is sent: when you keep it, it waits on the pipeline card and you apply on {view.company ? `${view.company}'s` : "the company's"} own page.
      </p>
      {changing ? (
        <div className="changeform">
          <label className="lbl">
            What should change?
            <textarea className="inp" rows={3} value={text} maxLength={2000} placeholder="Shorter letter, and lead with the pipeline work" onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => onAnswer("edit", text.trim())}>
              Ask for the change
            </button>
            <button type="button" className="lnk" onClick={() => setChanging(false)}>
              never mind
            </button>
          </div>
          <p className="cmt">// golem revises the draft once, then it is yours to keep or drop.</p>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => onAnswer("approve")}>
            Keep it
          </button>
          <button type="button" className="btn quiet" disabled={busy} onClick={() => setChanging(true)}>
            Change it
          </button>
          <button type="button" className="btn quiet" disabled={busy} onClick={() => onAnswer("reject")}>
            Drop it
          </button>
          <span className="grow" />
          <button type="button" className="lnk bad" disabled={busy} onClick={onCancel}>
            cancel the run
          </button>
        </div>
      )}
    </div>
  );
}

const CLOSED_NOTE = "The feed no longer lists this ad. It may be closed. You can still prepare an application.";

function StartForm({ info, initial, busy, onStart }: { info: StudioInfo; initial: string; busy: boolean; onStart: (questions: string) => void }) {
  const [questions, setQuestions] = useState(initial);
  const blocked = !info.hasCv ? "no CV" : !info.confirmed ? "no profile" : null;
  return (
    <form
      className="card startform"
      aria-label="Prepare the application"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !blocked) onStart(questions);
      }}
    >
      <h2 className="ptitle">Prepare the application</h2>
      <p className="lede">
        golem reads up on {info.posting.company || "the company"}, then writes the changes to your CV, a letter and the answers to the form. It stops and waits for you. Nothing is sent.
      </p>
      <label className="lbl">
        The form&apos;s questions, one per line (optional)
        <textarea className="inp" rows={4} value={questions} maxLength={10000} placeholder={"Why do you want to work here?\nWhat is your notice period?"} onChange={(e) => setQuestions(e.target.value)} />
      </label>
      {blocked === "no CV" ? (
        <p className="hidnote" role="status">
          No CV is stored. golem writes from your CV, so <a href="#profile">add it on the profile screen</a> first.
        </p>
      ) : null}
      {blocked === "no profile" ? (
        <p className="hidnote" role="status">
          Confirm your profile first, golem writes the draft from it. <a href="#profile">Open the profile</a>.
        </p>
      ) : null}
      {!info.golem.available ? (
        <p className="hidnote" role="status">
          golem is not available: {info.golem.reason ?? "no reason given"}. Nothing can be prepared now.
        </p>
      ) : null}
      <div className="row">
        <button type="submit" className="btn" disabled={busy || blocked !== null}>
          Prepare the application
        </button>
        <span className="faint">golem may take a few minutes. You can leave this page; the run goes on.</span>
      </div>
    </form>
  );
}

/** What the screen does with a preparation: load it, follow its run while it is open, and answer it. */
function useStudio(posting: number, onChange: () => void) {
  const [info, setInfo] = useState<StudioInfo | null>(null);
  const [prep, setPrep] = useState<PrepView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  const load = useCallback(() => {
    let alive = true;
    fetchStudio(posting).then(
      (i) => {
        if (!alive) return;
        setInfo(i);
        setPrep(i.preparation);
        setFailed(null);
      },
      (e: unknown) => alive && setFailed(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [posting]);
  // The screen is keyed by the posting, so a new posting starts from an empty state.
  useEffect(() => load(), [load]);

  const id = prep?.id ?? null;
  const open = prep !== null && isOpen(prep.status);
  useEffect(() => {
    if (id === null || !open) return;
    const ctl = new AbortController();
    followPreparation(
      id,
      (out) => {
        if (ctl.signal.aborted) return;
        if (out.kind === "view") {
          setPrep((was) => {
            if (was?.status !== out.view.status) changed.current();
            return out.view;
          });
          setProblem(null);
        } else setProblem(out.message);
      },
      ctl.signal,
    ).catch((e: unknown) => !ctl.signal.aborted && setProblem(`Lost contact with the draft: ${message(e)}`));
    return () => ctl.abort();
  }, [id, open]);

  const act = (what: () => Promise<PrepView | { canceled: boolean }>) => {
    setBusy(true);
    setProblem(null);
    what().then(
      (r) => {
        setBusy(false);
        if ("id" in r) setPrep(r);
        else load();
        changed.current();
      },
      (e: unknown) => {
        setBusy(false);
        setProblem(e instanceof ApiError && e.golem === false ? `golem is not available: ${e.message}` : message(e));
      },
    );
  };
  return {
    info,
    prep,
    failed,
    problem,
    busy,
    notice,
    start: (questions: string) =>
      act(() =>
        startPreparation(posting, questions).then((p) => {
          setNotice(p.adCheck?.notice ?? null);
          return p;
        }),
      ),
    answer: (verdict: "approve" | "edit" | "reject", text?: string) => prep && act(() => answerPreparation(prep.id, verdict, text)),
    cancel: () => prep && act(() => cancelPreparation(prep.id)),
    again: () => setPrep(null),
  };
}

export function StudioScreen({ posting, onChange }: { posting: number; onChange: () => void }) {
  const s = useStudio(posting, onChange);
  const { info, prep } = s;
  if (s.failed && !info) return <p className="err" role="alert">{s.failed}</p>;
  if (!info) return <p className="faint">Loading the studio…</p>;
  const p = info.posting;
  const running = prep?.status === "running";
  const waiting = prep?.status === "waiting";
  const kept = prep?.status === "kept" || prep?.status === "revised";
  return (
    <>
      <p className="backline">
        <a className="lnk" href="#today">
          ← Today
        </a>{" "}
        <a className="lnk" href="#pipeline">
          pipeline
        </a>
      </p>
      <div className="card studiohead">
        <h2 className="dtitle">{p.title}</h2>
        <p className="muted">
          <b>{p.company}</b>
          {p.place && p.place !== "?" ? ` · ${p.place}` : ""} ·{" "}
          {p.url ? (
            <a href={p.url} target="_blank" rel="noopener noreferrer">
              the posting ↗
            </a>
          ) : (
            <span className="faint">no link to the posting</span>
          )}
          {!p.hasText ? <span className="faint"> · newmonday has no text for this posting, so golem works from the title and company</span> : null}
        </p>
        {s.notice ?? (p.closed ? CLOSED_NOTE : null) ? (
          <p className="hidnote" role="status">
            {s.notice ?? CLOSED_NOTE}
          </p>
        ) : null}
      </div>

      {prep ? (
        <p className={`prepstatus ${prep.status}`} role="status">
          <b>{statusWords(prep.status)}</b>
          {prep.finishedAt ? <span className="faint"> · {prep.finishedAt.slice(0, 10)}</span> : null}
        </p>
      ) : null}
      {s.problem ? (
        <p className="steps bad" role="alert">
          {s.problem}
        </p>
      ) : null}

      {!prep ? <StartForm info={info} initial="" busy={s.busy} onStart={s.start} /> : null}

      {running ? (
        <div className="card" aria-busy="true">
          <h2 className="ptitle">golem is working on it</h2>
          <RunSteps steps={prep.steps} running />
          <div className="row">
            <button type="button" className="btn quiet" disabled={s.busy} onClick={s.cancel}>
              Cancel
            </button>
            <span className="faint">You can leave this page; the run goes on and shows under NEEDS YOU when it waits.</span>
          </div>
        </div>
      ) : null}

      {waiting && prep.draft ? (
        <>
          <RunSteps steps={prep.steps} running={false} />
          <DraftTabs view={prep} final={false} />
          <ReviewBar view={prep} busy={s.busy} onAnswer={s.answer} onCancel={s.cancel} />
        </>
      ) : null}
      {waiting && !prep.draft ? <p className="err" role="alert">The run waits for you, but golem sent no draft to show. Cancel it and try again.</p> : null}

      {kept && prep.draft ? (
        <>
          <DraftTabs view={prep} final />
          <div className="card">
            <p className="lede">
              {prep.status === "revised" ? "This is the draft after your change. " : ""}
              It is kept with the card on your pipeline. Nothing was sent: copy what you need and apply on the company&apos;s own page.
            </p>
            <div className="row">
              {p.url ? (
                <a className="btn" href={p.url} target="_blank" rel="noopener noreferrer">
                  Open the posting ↗
                </a>
              ) : null}
              <a className="btn quiet" href="#pipeline">
                To the pipeline
              </a>
              <button type="button" className="btn quiet" onClick={s.again}>
                Prepare it again
              </button>
            </div>
          </div>
        </>
      ) : null}

      {prep?.status === "dropped" ? (
        <>
          <div className="card">
            <p className="lede">You dropped this draft. The research stays here in case it helps.</p>
            <div className="row">
              <button type="button" className="btn" onClick={s.again}>
                Prepare it again
              </button>
            </div>
          </div>
          {prep.research ? <DraftTabs view={prep} final /> : null}
        </>
      ) : null}

      {prep?.status === "failed" || prep?.status === "canceled" ? (
        <div className="card">
          <p className={prep.status === "failed" ? "err" : "lede"} role={prep.status === "failed" ? "alert" : undefined}>
            {prep.status === "failed" ? `golem could not finish the draft: ${prep.error ?? "no reason given"}.` : "The run was canceled. No draft was kept."}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={s.again}>
              Try again
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
