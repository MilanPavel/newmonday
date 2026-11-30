import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { InterviewForm } from "./prep-interview.tsx";
import { shortDay } from "./prep-words.ts";
import { addApplication, deleteApplication, editApplication, fetchBoard, moveApplication, STAGES, type Application, type InterviewEdit, type Stage } from "./api.ts";

export const STAGE_WORDS: Record<Stage, string> = { saved: "Saved", drafting: "Drafting", applied: "Applied", interview: "Interview", offer: "Offer", closed: "Closed" };

/** The cards of one stage, top to bottom. */
export const laneOf = (apps: Application[], stage: Stage): Application[] => apps.filter((a) => a.stage === stage).sort((a, b) => a.position - b.position || a.id - b.id);

/**
 * Where the cards stand when `id` sits at `index` of `stage` (past the end means the bottom). Positions stay 0..n-1 in
 * both stages. The page shows this at once; the server does the same sum and has the last word.
 */
export function moveIn(apps: Application[], id: number, stage: Stage, index: number): Application[] {
  const card = apps.find((a) => a.id === id);
  if (!card) return apps;
  const target = laneOf(apps, stage).filter((a) => a.id !== id);
  target.splice(Math.min(Math.max(index, 0), target.length), 0, { ...card, stage });
  const source = card.stage === stage ? [] : laneOf(apps, card.stage).filter((a) => a.id !== id);
  const rest = apps.filter((a) => a.id !== id && a.stage !== stage && a.stage !== card.stage);
  return [...rest, ...source.map((a, i) => ({ ...a, position: i })), ...target.map((a, i) => ({ ...a, position: i }))];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-01 as "1 Dec". */
export const shortDate = (d: string): string => {
  const [, m, day] = d.split("-");
  return `${Number(day)} ${MONTHS[Number(m) - 1] ?? ""}`.trim();
};

/** "late" when the next date is past, "today" when it is today. */
export const dueOf = (a: Application, today: string): "late" | "today" | null => (a.nextDate === null || a.stage === "closed" ? null : a.nextDate < today ? "late" : a.nextDate === today ? "today" : null);

/** What a card says of its application draft. A dropped, failed or canceled one says nothing. */
const DRAFT_WORDS: Record<string, string> = { running: "draft: golem is writing", waiting: "draft: waiting for you", kept: "draft ready", revised: "draft ready" };

const inStage = (a: Application): string => (a.days === 0 ? `new in ${a.stage} today` : `${a.days} day${a.days === 1 ? "" : "s"} in ${a.stage}`);

type Over = { stage: Stage; index: number };
type Lifted = { id: number; stage: Stage; index: number; from: { stage: Stage; index: number } };

function Card({ a, today, selected, lifted, dragging, onOpen, onDragStart, onDragEnd, onKey }: {
  a: Application;
  today: string;
  selected: boolean;
  lifted: boolean;
  dragging: boolean;
  onOpen: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onKey: (e: KeyboardEvent) => void;
}) {
  const due = dueOf(a, today);
  const cls = ["kc", due ? "late" : "", selected ? "sel" : "", lifted ? "lifted" : "", dragging ? "ghosting" : ""].filter(Boolean).join(" ");
  return (
    <li className={cls} draggable data-card={a.id} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <button type="button" className="kc-open" aria-pressed={lifted} aria-expanded={selected} aria-describedby="kc-help" onClick={onOpen} onKeyDown={onKey} onKeyUp={(e) => e.key === " " && e.preventDefault()}>
        <b>{a.title}</b>
        <span className="co">
          {a.company}
          {a.place ? ` · ${a.place}` : ""}
        </span>
        <span className="nx">
          {a.nextStep || "no next step"}
          {a.nextDate ? ` · ${shortDate(a.nextDate)}` : ""}
          {due ? <em className="due">{due === "late" ? "overdue" : "due today"}</em> : null}
        </span>
        <span className="days">{inStage(a)}</span>
        <span className="kc-score">{a.score != null ? `score ${a.score}` : "not scored"}</span>
        {a.adClosed ? <span className="tag warn">ad closed</span> : null}
        {a.studio && DRAFT_WORDS[a.studio.status] ? <span className={`draftflag ${a.studio.status}`}>{DRAFT_WORDS[a.studio.status]}</span> : null}
        {a.interview?.date ? <span className="kc-iv">{shortDay(a.interview.date)}{a.interview.time ? ` ${a.interview.time}` : ""}</span> : null}
      </button>
      {a.interview?.date ? (
        <a className="kc-prep" href={`#prep/a/${a.id}`}>
          prep{" "}<span className="sr">for {a.title} at {a.company}</span>
        </a>
      ) : null}
    </li>
  );
}

function Panel({ a, today, onClose, onSave, onInterview, onMove, onDelete }: {
  a: Application;
  today: string;
  onClose: () => void;
  onSave: (edit: { note: string; nextStep: string; nextDate: string | null }) => Promise<void>;
  onInterview: (edit: InterviewEdit) => Promise<void>;
  onMove: (stage: Stage) => void;
  onDelete: () => void;
}) {
  const [note, setNote] = useState(a.note);
  const [step, setStep] = useState(a.nextStep);
  const [date, setDate] = useState(a.nextDate ?? "");
  const [saved, setSaved] = useState(false);
  const [sure, setSure] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const due = dueOf(a, today);
  const dirty = note !== a.note || step !== a.nextStep || date !== (a.nextDate ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ note, nextStep: step, nextDate: date || null }).then(() => setSaved(true), () => setSaved(false));
  };
  return (
    <aside className="side" aria-label={`${a.title} at ${a.company}`} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="row head">
        <h2 className="sidetitle" tabIndex={-1} ref={head}>
          {a.title}
        </h2>
        <button type="button" className="lnk" onClick={onClose}>
          close
        </button>
      </div>
      <p className="muted">
        <b>{a.company}</b>
        {a.place ? ` · ${a.place}` : ""} · {inStage(a)}
        {due ? <em className="due">{due === "late" ? "overdue" : "due today"}</em> : null}
      </p>
      <p className="muted">{a.url ? <a href={a.url} target="_blank" rel="noreferrer">the posting</a> : <span className="faint">no link to the posting</span>}{a.adClosed ? <> <span className="tag warn">ad closed</span> <span className="faint">the feed no longer lists it</span></> : null}</p>
      <p className="muted">
        <a className="btn" href={`#studio/${a.posting}`}>
          {a.studio && (a.studio.status === "kept" || a.studio.status === "revised") ? "Open the draft" : a.studio && (a.studio.status === "running" || a.studio.status === "waiting") ? "Open the studio" : "Prepare the application"}
        </a>{" "}
        <a className="btn quiet" href={`#prep/a/${a.id}/drill/new`}>
          Rehearse the interview
        </a>
        {a.interview?.date ? (
          <>
            {" "}
            <a className="btn quiet" href={`#prep/a/${a.id}`}>
              Open the prep pack
            </a>
          </>
        ) : null}
      </p>
      <label className="lbl">
        Move to
        <select className="inp" value={a.stage} onChange={(e) => onMove(e.target.value as Stage)}>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_WORDS[s]}
            </option>
          ))}
        </select>
      </label>
      <form onSubmit={submit}>
        <label className="lbl">
          Note
          <textarea className="inp" rows={5} value={note} onChange={(e) => (setNote(e.target.value), setSaved(false))} />
        </label>
        <label className="lbl">
          Next step
          <input className="inp" value={step} placeholder="Send the CV" onChange={(e) => (setStep(e.target.value), setSaved(false))} />
        </label>
        <label className="lbl">
          Next date
          <input className="inp" type="date" value={date} onChange={(e) => (setDate(e.target.value), setSaved(false))} />
        </label>
        <div className="row">
          <button className="btn" type="submit" disabled={!dirty}>
            Save
          </button>
          <span className="faint" role="status">
            {saved && !dirty ? "saved" : ""}
          </span>
        </div>
      </form>
      <h3 className="ptitle hist">Interview</h3>
      <InterviewForm key={a.id} id={`iv${a.id}`} value={a.interview ?? null} onSave={onInterview} />
      <h3 className="ptitle hist">History</h3>
      <ol className="histlist">
        {[...a.history].reverse().map((h) => (
          <li key={`${h.at}-${h.to}`}>
            <time dateTime={h.at}>{h.at.slice(0, 10)}</time> {h.from ? `${STAGE_WORDS[h.from]} → ${STAGE_WORDS[h.to]}` : `added to ${STAGE_WORDS[h.to]}`}
          </li>
        ))}
      </ol>
      <div className="row">
        {sure ? (
          <>
            <button type="button" className="btn danger" onClick={onDelete}>
              Yes, delete it
            </button>
            <button type="button" className="lnk" onClick={() => setSure(false)}>
              keep it
            </button>
          </>
        ) : (
          <button type="button" className="lnk bad" onClick={() => setSure(true)}>
            delete this card
          </button>
        )}
      </div>
    </aside>
  );
}

export function PipelineScreen({ onChange }: { onChange: () => void }) {
  const [apps, setApps] = useState<Application[]>([]);
  const [today, setToday] = useState("");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const [said, setSaid] = useState("");
  const focus = useRef<number | null>(null);

  const take = useCallback(
    (b: { today: string; applications: Application[] }) => {
      setApps(b.applications);
      setToday(b.today);
      onChange();
    },
    [onChange],
  );
  const load = useCallback(() => {
    fetchBoard().then(
      (b) => {
        setApps(b.applications);
        setToday(b.today);
        setError(null);
        setReady(true);
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setReady(true);
      },
    );
  }, []);
  useEffect(load, [load]);

  // A card that changes lane is a new element; give the focus back to it.
  useLayoutEffect(() => {
    if (focus.current === null) return;
    document.querySelector<HTMLButtonElement>(`[data-card="${focus.current}"] .kc-open`)?.focus();
    focus.current = null;
  });

  const shown = lifted ? moveIn(apps, lifted.id, lifted.stage, lifted.index) : apps;
  const lanes = STAGES.map((s) => laneOf(shown, s));

  const failed = (err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
    load();
  };
  const commit = (id: number, stage: Stage, index: number) => {
    const card = apps.find((a) => a.id === id);
    if (!card) return;
    const at = laneOf(apps, card.stage).findIndex((a) => a.id === id);
    if (card.stage === stage && (at === index || (index >= laneOf(apps, stage).length && at === laneOf(apps, stage).length - 1))) return;
    setError(null);
    setApps(moveIn(apps, id, stage, index));
    moveApplication(id, stage, index).then(take, failed);
  };

  const indexAt = (laneEl: HTMLElement, y: number, skip: number | null): number => {
    let n = 0;
    for (const el of laneEl.querySelectorAll<HTMLElement>("[data-card]")) {
      if (Number(el.dataset["card"]) === skip) continue;
      const r = el.getBoundingClientRect();
      if (y > r.top + r.height / 2) n++;
    }
    return n;
  };
  const onDragOver = (e: DragEvent<HTMLElement>, stage: Stage) => {
    if (dragId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const index = indexAt(e.currentTarget, e.clientY, dragId);
    if (over?.stage !== stage || over.index !== index) setOver({ stage, index });
  };
  const onDrop = (e: DragEvent<HTMLElement>, stage: Stage) => {
    if (dragId === null) return;
    e.preventDefault();
    const index = indexAt(e.currentTarget, e.clientY, dragId);
    const id = dragId;
    setDragId(null);
    setOver(null);
    commit(id, stage, index);
  };

  const word = (id: number, stage: Stage, index: number) => {
    const a = apps.find((x) => x.id === id);
    return `${a?.title ?? "card"}: ${STAGE_WORDS[stage]}, place ${index + 1} of ${laneOf(moveIn(apps, id, stage, index), stage).length}`;
  };
  const onKey = (a: Application) => (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (!lifted) {
      if (e.key === " ") {
        e.preventDefault();
        const index = laneOf(apps, a.stage).findIndex((x) => x.id === a.id);
        setLifted({ id: a.id, stage: a.stage, index, from: { stage: a.stage, index } });
        setSaid(`Picked up ${a.title}. Arrow keys move it, space drops it, escape puts it back.`);
      }
      return;
    }
    if (lifted.id !== a.id) return;
    const si = STAGES.indexOf(lifted.stage);
    let next: Lifted | null = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const stage = STAGES[Math.min(STAGES.length - 1, Math.max(0, si + (e.key === "ArrowRight" ? 1 : -1)))] ?? lifted.stage;
      const room = laneOf(apps, stage).filter((x) => x.id !== a.id).length;
      next = { ...lifted, stage, index: Math.min(lifted.index, room) };
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const room = laneOf(apps, lifted.stage).filter((x) => x.id !== a.id).length;
      next = { ...lifted, index: Math.min(room, Math.max(0, lifted.index + (e.key === "ArrowDown" ? 1 : -1))) };
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      setLifted(null);
      focus.current = a.id;
      setSaid(`Dropped. ${word(a.id, lifted.stage, lifted.index)}`);
      commit(a.id, lifted.stage, lifted.index);
      return;
    } else if (e.key === "Escape") {
      e.preventDefault();
      setLifted(null);
      focus.current = a.id;
      setSaid(`Put ${a.title} back.`);
      return;
    }
    if (next) {
      e.preventDefault();
      focus.current = a.id;
      setLifted(next);
      setSaid(word(a.id, next.stage, next.index));
    }
  };

  const [form, setForm] = useState({ title: "", company: "", url: "" });
  const [adding, setAdding] = useState(false);
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.company.trim() || adding) return;
    setAdding(true);
    setError(null);
    addApplication({ title: form.title, company: form.company, ...(form.url.trim() ? { url: form.url } : {}) }).then(
      (b) => {
        take(b);
        setForm({ title: "", company: "", url: "" });
        setAdding(false);
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setAdding(false);
      },
    );
  };

  const open = apps.find((a) => a.id === selected) ?? null;
  const close = () => {
    focus.current = selected;
    setSelected(null);
  };

  return (
    <>
      <p className="sub">Drag a card, or press space on it, move it with the arrow keys and press space again to drop it.</p>
      <p id="kc-help" className="sr">
        Press enter to open the card, space to pick it up.
      </p>
      <div className="sr" role="status" aria-live="polite">
        {said}
      </div>
      <form className="card addcard" onSubmit={add} aria-label="Add a posting by hand">
        <h2 className="ptitle">Add a posting by hand</h2>
        <div className="row">
          <input className="inp" aria-label="Title" placeholder="Senior Data Engineer" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input className="inp" aria-label="Company" placeholder="Wolt" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
          <input className="inp" aria-label="Link" placeholder="https://… (optional)" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
          <button className="btn" type="submit" disabled={adding || !form.title.trim() || !form.company.trim()}>
            Add to saved
          </button>
        </div>
      </form>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      {ready && apps.length === 0 && !error ? <p className="hidnote">Nothing in the pipeline yet. Add a posting above, and it lands in Saved. // nothing is sent without you.</p> : null}
      <div className={open ? "pipe withside" : "pipe"}>
        <div className="board">
          {STAGES.map((stage, i) => {
            const cards = lanes[i] ?? [];
            const others = cards.filter((a) => a.id !== dragId);
            return (
              <section key={stage} className={over?.stage === stage ? "lane over" : "lane"} aria-labelledby={`lane-${stage}`} onDragOver={(e) => onDragOver(e, stage)} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)} onDrop={(e) => onDrop(e, stage)}>
                <h2 className="lanehead" id={`lane-${stage}`}>
                  {STAGE_WORDS[stage]}
                  <span>{cards.length}</span>
                </h2>
                <ul className="cards" aria-label={`${STAGE_WORDS[stage]} cards`}>
                  {cards.map((a) => (
                    <Slotted key={a.id} before={over?.stage === stage && dragId !== null && a.id !== dragId && others.indexOf(a) === over.index}>
                      <Card
                        a={a}
                        today={today}
                        selected={selected === a.id}
                        lifted={lifted?.id === a.id}
                        dragging={dragId === a.id}
                        onOpen={() => setSelected(selected === a.id ? null : a.id)}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", String(a.id));
                          e.dataTransfer.effectAllowed = "move";
                          setDragId(a.id);
                        }}
                        onDragEnd={() => (setDragId(null), setOver(null))}
                        onKey={onKey(a)}
                      />
                    </Slotted>
                  ))}
                  {over?.stage === stage && dragId !== null && over.index >= others.length ? <li className="slot" aria-hidden="true" /> : null}
                </ul>
                {cards.length === 0 ? <div className="ghost">{stage === "offer" ? "// champagne goes here" : "// empty"}</div> : null}
              </section>
            );
          })}
        </div>
        {open ? (
          <Panel
            key={open.id}
            a={open}
            today={today}
            onClose={close}
            onSave={(edit) => editApplication(open.id, edit).then(take, (err: unknown) => (failed(err), Promise.reject(err)))}
            onInterview={(edit) => editApplication(open.id, edit).then(take)}
            onMove={(stage) => commit(open.id, stage, Number.MAX_SAFE_INTEGER)}
            onDelete={() => {
              setSelected(null);
              deleteApplication(open.id).then(take, failed);
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/** A drop slot before a card, then the card. */
function Slotted({ before, children }: { before: boolean; children: ReactNode }) {
  return (
    <>
      {before ? <li className="slot" aria-hidden="true" /> : null}
      {children}
    </>
  );
}
