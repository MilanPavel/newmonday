import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createStory, deleteStory, fetchStories, fetchStoryDraft, startStoryDraft, updateStory, type GolemState, type Story, type StoryDraft, type StoryFields } from "./prep-api.ts";
import { message } from "./words.ts";

const EMPTY: StoryFields = { title: "", situation: "", task: "", action: "", result: "", number: "" };
const PARTS = [
  ["situation", "Situation", "Where you were and what was going on."],
  ["task", "Task", "What you had to get done."],
  ["action", "Action", "What you did, in the first person."],
  ["result", "Result", "What changed, and how you know."],
] as const;

function StoryForm({ initial, onSave, onCancel, label }: { initial: StoryFields; onSave: (s: StoryFields) => Promise<void>; onCancel: () => void; label: string }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const set = (k: keyof StoryFields) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!v.title.trim()) {
      setError("A story needs a title.");
      return;
    }
    setBusy(true);
    setError(null);
    onSave(v).catch((err: unknown) => {
      setError(message(err));
      setBusy(false);
    });
  };
  return (
    <form className="pr-sform" onSubmit={submit} aria-label={label} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <label className="pr-lbl" htmlFor={`${id}-t`}>
        Title
      </label>
      <input id={`${id}-t`} className="pr-in" value={v.title} maxLength={200} autoFocus placeholder="The Airflow move" onChange={set("title")} />
      {PARTS.map(([k, name, hint]) => (
        <div key={k}>
          <label className="pr-lbl" htmlFor={`${id}-${k}`}>
            {name} <span className="pr-hint">{hint}</span>
          </label>
          <textarea id={`${id}-${k}`} className="pr-in pr-ta" rows={3} maxLength={1500} value={v[k]} onChange={set(k)} />
        </div>
      ))}
      <label className="pr-lbl" htmlFor={`${id}-n`}>
        One number <span className="pr-hint">the figure that makes it real</span>
      </label>
      <input id={`${id}-n`} className="pr-in pr-short" value={v.number} maxLength={80} placeholder="40 jobs, 3 weeks, 12%" onChange={set("number")} />
      <div className="pr-row">
        <button type="submit" className="pr-btn p">
          {busy ? "Saving…" : "Save the story"}
        </button>
        <button type="button" className="pr-lnk" onClick={onCancel}>
          cancel
        </button>
      </div>
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function StoryCard({ s, editing, onEdit, onSave, onCancel, onDelete }: { s: Story; editing: boolean; onEdit: () => void; onSave: (f: StoryFields) => Promise<void>; onCancel: () => void; onDelete: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  if (editing) {
    return (
      <li className="pr-story editing">
        <StoryForm initial={{ title: s.title, situation: s.situation, task: s.task, action: s.action, result: s.result, number: s.number }} onSave={onSave} onCancel={onCancel} label={`Edit ${s.title}`} />
      </li>
    );
  }
  return (
    <li className="pr-story">
      <div className="pr-sh">
        <h3>{s.title}</h3>
        {s.number ? <span className="pr-num">{s.number}</span> : null}
        <span className="pr-yours">{s.draftedBy === "golem" ? "drafted by golem" : "yours"}</span>
      </div>
      <dl className="pr-star">
        {PARTS.map(([k, name]) =>
          s[k] ? (
            <div key={k}>
              <dt>{name}</dt>
              <dd>{s[k]}</dd>
            </div>
          ) : null,
        )}
      </dl>
      {!PARTS.some(([k]) => s[k]) ? <p className="pr-faint">Nothing written yet. Edit it and fill in the four parts.</p> : null}
      <div className="pr-row">
        <button ref={edit} type="button" className="pr-lnk" onClick={onEdit}>
          edit{" "}<span className="sr">{s.title}</span>
        </button>
        {sure ? (
          <>
            <span className="pr-sure">Delete it? Packs that used it say "no story" for that ask.</span>
            <button type="button" className="pr-btn danger" onClick={() => onDelete().catch((err: unknown) => setError(message(err)))}>
              Yes, delete it
            </button>
            <button type="button" className="pr-lnk" onClick={() => setSure(false)}>
              keep it
            </button>
          </>
        ) : (
          <button type="button" className="pr-lnk bad" onClick={() => setSure(true)}>
            delete{" "}<span className="sr">{s.title}</span>
          </button>
        )}
      </div>
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** The story bank: every pack uses these. Add, edit, delete, or let golem draft them from the CV. */
export function StoryBank({ onChanged }: { onChanged: () => void }) {
  const [stories, setStories] = useState<Story[] | null>(null);
  const [golem, setGolem] = useState<GolemState | null>(null);
  const [draft, setDraft] = useState<StoryDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<number | "new" | null>(null);
  const [said, setSaid] = useState("");
  const add = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => {
    fetchStories().then(
      (v) => (setStories(v.stories), setGolem(v.golem), setDraft(v.draft), setError(null)),
      (err: unknown) => setError(message(err)),
    );
  }, []);
  useEffect(load, [load]);
  const running = draft?.state === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      fetchStoryDraft().then(
        (d) => {
          setDraft(d);
          if (d.state !== "running") {
            load();
            onChanged();
          }
        },
        () => undefined,
      );
    }, 1500);
    return () => clearInterval(t);
  }, [running, load, onChanged]);
  const ask = () => {
    setError(null);
    startStoryDraft().then(
      (a) => (setDraft(a.draft), setGolem(a.golem)),
      (err: unknown) => setError(message(err)),
    );
  };
  const done = (text: string) => {
    setEdit(null);
    setSaid(text);
    onChanged();
    setTimeout(() => add.current?.focus(), 0);
  };
  return (
    <div className="pr-bank">
      <div className="pr-hd">
        <div>
          <div className="pr-date">Your story bank</div>
          <h2 id="pk-title" className="pr-title" tabIndex={-1}>
            Your stories{stories ? ` · ${stories.length}` : ""}
          </h2>
          <div className="pr-subline">Each story is Situation, Task, Action, Result, with one number. Edit one and every pack uses it.</div>
        </div>
        <div className="pr-pact">
          <button ref={add} type="button" className="pr-btn p" onClick={() => setEdit("new")}>
            Add a story
          </button>
          <button type="button" className="pr-btn g" onClick={ask}>
            Draft from my CV
          </button>
        </div>
      </div>
      {golem && !golem.available ? (
        <p className="pr-note">
          golem is not available{golem.reason ? `: ${golem.reason}` : ""}. You can write stories yourself; "Draft from my CV" explains again if golem is still away.
        </p>
      ) : null}
      {draft?.state === "running" ? (
        <p className="pr-writing pr-block" role="status">
          <span /> golem is drafting your stories from your CV. It adds them below; yours stay as they are.
        </p>
      ) : draft?.state === "done" ? (
        <p className="pr-banner ok" role="status">
          golem added {draft.added} {draft.added === 1 ? "story" : "stories"} from your CV. Read them, edit them, make them yours.
        </p>
      ) : draft?.state === "failed" ? (
        <div className="pr-miss" role="status">
          <p>
            <b>golem could not draft your stories.</b> {draft.error ?? ""} The stories you have are untouched.
          </p>
          <button type="button" className="pr-lnk" onClick={ask}>
            try again
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
      {stories === null ? (
        <p className="pr-load" role="status">
          Loading your stories…
        </p>
      ) : (
        <ul className="pr-stories">
          {edit === "new" ? (
            <li className="pr-story editing">
              <StoryForm
                initial={EMPTY}
                label="Add a story"
                onSave={async (f) => {
                  const s = await createStory(f);
                  setStories((all) => [...(all ?? []), s]);
                  done(`Added ${s.title}.`);
                }}
                onCancel={() => setEdit(null)}
              />
            </li>
          ) : null}
          {stories.map((s) => (
            <StoryCard
              key={s.id}
              s={s}
              editing={edit === s.id}
              onEdit={() => setEdit(s.id)}
              onCancel={() => setEdit(null)}
              onSave={async (f) => {
                const next = await updateStory(s.id, f);
                setStories((all) => (all ?? []).map((x) => (x.id === s.id ? next : x)));
                done(`Saved ${next.title}.`);
              }}
              onDelete={async () => {
                setStories(await deleteStory(s.id));
                done("Story deleted.");
              }}
            />
          ))}
        </ul>
      )}
      {stories && stories.length === 0 && edit !== "new" ? (
        <div className="pr-empty">
          <p className="pr-empty-h">No stories yet</p>
          <p>The interview asks for examples: a pipeline you owned, a failure, a conflict. Write one in the Situation, Task, Action, Result shape, or let golem draft a first set from your CV.</p>
        </div>
      ) : null}
      <div className="sr" role="status" aria-live="polite">
        {said}
      </div>
    </div>
  );
}
