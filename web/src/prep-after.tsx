import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createDebrief, deleteDebrief, draftThankYou, fetchDebrief, fetchDebriefs, saveThankYou, type Debrief, type Pack } from "./prep-api.ts";
import { Card } from "./prep-sections.tsx";
import { dayMonth, weekday } from "./prep-words.ts";
import { message } from "./words.ts";

/** The thank-you draft of one debrief: golem's note to copy and send yourself. newMonday sends nothing. */
function ThankYouNote({ d, onChange }: { d: Debrief; onChange: (d: Debrief) => void }) {
  const t = d.thankYou;
  const [subject, setSubject] = useState(t.subject);
  const [body, setBody] = useState(t.body);
  const [copied, setCopied] = useState<"" | "copied" | "failed">("");
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const sid = useId();
  const bid = useId();
  // Follow a note that is being written.
  useEffect(() => {
    if (t.status !== "writing") return;
    const timer = setInterval(() => {
      fetchDebrief(d.id).then(onChange, () => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [t.status, d.id, onChange]);
  const ask = () => {
    setError(null);
    draftThankYou(d.id).then(
      (a) => {
        setSubject(a.debrief.thankYou.subject);
        setBody(a.debrief.thankYou.body);
        onChange(a.debrief);
      },
      (err: unknown) => setError(message(err)),
    );
  };
  const save = () => {
    if (subject === t.subject && body === t.body) return;
    saveThankYou(d.id, subject, body).then(onChange, (err: unknown) => setError(message(err)));
  };
  const copy = async () => {
    const text = `${subject.trim() ? `Subject: ${subject.trim()}\n\n` : ""}${body}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied("copied");
    } catch {
      // No clipboard here: select the text so the person can copy it by hand.
      area.current?.focus();
      area.current?.select();
      setCopied("failed");
    }
  };
  return (
    <div className="pr-thanks">
      <h5>Thank-you note</h5>
      {t.status === "writing" ? (
        <p className="pr-writing" role="status">
          <span /> golem is writing the note…
        </p>
      ) : t.status === "waiting" ? (
        <div className="pr-miss" role="status">
          <p>
            <b>golem is not available, so the note is not written yet.</b> {t.error ?? ""} Your debrief is saved. Press the button when golem is back.
          </p>
          <button type="button" className="pr-btn g" onClick={ask}>
            Draft the note now
          </button>
        </div>
      ) : t.status === "failed" ? (
        <div className="pr-miss" role="status">
          <p>
            <b>golem could not write the note.</b> {t.error ?? ""}
          </p>
          <button type="button" className="pr-btn g" onClick={ask}>
            Try again
          </button>
        </div>
      ) : t.status === "none" ? (
        <button type="button" className="pr-btn g" onClick={ask}>
          Draft a thank-you note
        </button>
      ) : (
        <>
          <label className="pr-lbl" htmlFor={sid}>
            Subject
          </label>
          <input id={sid} className="pr-in" value={subject} onChange={(e) => setSubject(e.target.value)} onBlur={save} />
          <label className="pr-lbl" htmlFor={bid}>
            Note
          </label>
          <textarea id={bid} ref={area} className="pr-in pr-ta" rows={7} value={body} onChange={(e) => (setBody(e.target.value), setCopied(""))} onBlur={save} />
          <div className="pr-row">
            <button type="button" className="pr-btn p" onClick={() => void copy()}>
              Copy the note
            </button>
            <button type="button" className="pr-lnk" onClick={ask}>
              write it again
            </button>
            <span className="pr-saved" role="status">
              {copied === "copied" ? "copied" : copied === "failed" ? "select the text and copy it" : ""}
            </span>
          </div>
          <p className="pr-note">newMonday sends nothing. Copy the note and send it yourself.</p>
        </>
      )}
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function DebriefItem({ d, onChange, onGone }: { d: Debrief; onChange: (d: Debrief) => void; onGone: () => void }) {
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <article className="pr-debrief" aria-label={`Debrief of round ${d.round}`}>
      <h4>
        Round {d.round}
        {d.heldOn ? ` · ${dayMonth(d.heldOn)}` : ""}
      </h4>
      {d.questions.length ? (
        <>
          <p className="pr-sub">They asked</p>
          <ul className="pr-asked">
            {d.questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </>
      ) : null}
      {d.body ? <p className="pr-went">{d.body}</p> : null}
      <ThankYouNote key={`${d.id}-${d.thankYou.status === "ready"}`} d={d} onChange={onChange} />
      <div className="pr-row">
        {sure ? (
          <>
            <button
              type="button"
              className="pr-btn danger"
              onClick={() =>
                deleteDebrief(d.id).then(onGone, (err: unknown) => setError(message(err)))
              }
            >
              Yes, delete this debrief
            </button>
            <button type="button" className="pr-lnk" onClick={() => setSure(false)}>
              keep it
            </button>
          </>
        ) : (
          <button type="button" className="pr-lnk bad" onClick={() => setSure(true)}>
            delete this debrief
          </button>
        )}
      </div>
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

/** After the interview: write down what they asked (it goes into the next round's pack), and get golem's thank-you draft. */
export function After({ pack, reload }: { pack: Pack; reload: () => void }) {
  const app = pack.application;
  const [debriefs, setDebriefs] = useState<Debrief[] | null>(null);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState("");
  const [body, setBody] = useState("");
  const [round, setRound] = useState(String(pack.round));
  const [heldOn, setHeldOn] = useState(pack.interview?.date ?? "");
  const [step, setStep] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const first = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (app === null) return;
    let alive = true;
    fetchDebriefs(app).then(
      (d) => alive && setDebriefs(d),
      (err: unknown) => alive && (setDebriefs([]), setLoadError(message(err))),
    );
    return () => {
      alive = false;
    };
  }, [app]);
  if (app === null) return null;
  const day = pack.interview?.date ?? null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!asked.trim() && !body.trim()) {
      setError("Write what happened or what they asked.");
      return;
    }
    setBusy(true);
    setError(null);
    createDebrief({ application: app, body, questions: asked, round: Math.max(1, Math.round(Number(round)) || pack.round), heldOn: heldOn || null, ...(step.trim() ? { nextStep: step.trim() } : {}), ...(next ? { nextDate: next } : {}) }).then(
      (a) => {
        setDebriefs((d) => [...(d ?? []), a.debrief]);
        setOpen(false);
        setAsked("");
        setBody("");
        setStep("");
        setNext("");
        setBusy(false);
        setSaid("Debrief saved.");
        reload();
      },
      (err: unknown) => {
        setError(message(err));
        setBusy(false);
      },
    );
  };
  const replace = (d: Debrief) => setDebriefs((all) => (all ?? []).map((x) => (x.id === d.id ? d : x)));
  return (
    <Card id="pk-after" title={day ? `After ${weekday(day)}` : "After the interview"} className="after">
      <p className="pr-note first">Write down what they asked while it is fresh: it goes into the next round's pack. golem drafts a thank-you note for you to send yourself, and you can set the card's next date.</p>
      {loadError ? (
        <p className="pr-err" role="alert">
          {loadError}
        </p>
      ) : null}
      {(debriefs ?? []).map((d) => (
        <DebriefItem
          key={d.id}
          d={d}
          onChange={replace}
          onGone={() => {
            setDebriefs((all) => (all ?? []).filter((x) => x.id !== d.id));
            setSaid("Debrief deleted.");
            reload();
            toggle.current?.focus();
          }}
        />
      ))}
      {open ? (
        <form className="pr-dform" onSubmit={submit} aria-label="Debrief">
          <label className="pr-lbl">
            What they asked, one question to a line
            <textarea ref={first} className="pr-in pr-ta" rows={4} value={asked} placeholder={"Walk us through your first hour when the numbers are wrong.\nWhy streaming?"} onChange={(e) => setAsked(e.target.value)} autoFocus />
          </label>
          <label className="pr-lbl">
            How it went
            <textarea className="pr-in pr-ta" rows={4} value={body} placeholder="Who you met, how it felt, what they said about the next step." onChange={(e) => setBody(e.target.value)} />
          </label>
          <div className="pr-ifields">
            <label className="pr-lbl">
              Round
              <input className="pr-in" type="number" min={1} max={20} value={round} onChange={(e) => setRound(e.target.value)} />
            </label>
            <label className="pr-lbl">
              Held on
              <input className="pr-in" type="date" value={heldOn} onChange={(e) => setHeldOn(e.target.value)} />
            </label>
            <label className="pr-lbl">
              Next step
              <input className="pr-in" value={step} placeholder="Wait for their answer" onChange={(e) => setStep(e.target.value)} />
            </label>
            <label className="pr-lbl">
              Next date
              <input className="pr-in" type="date" value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
          </div>
          <div className="pr-row">
            <button type="submit" className="pr-btn p">
              {busy ? "Saving…" : "Save the debrief"}
            </button>
            <button type="button" className="pr-lnk" onClick={() => (setOpen(false), toggle.current?.focus())}>
              cancel
            </button>
          </div>
          {error ? (
            <p className="pr-err" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <button ref={toggle} type="button" className="pr-btn g" aria-expanded={false} onClick={() => setOpen(true)}>
          {(debriefs ?? []).length ? "Write another debrief" : "Debrief"}
        </button>
      )}
      <div className="sr" role="status" aria-live="polite">
        {said}
      </div>
    </Card>
  );
}
