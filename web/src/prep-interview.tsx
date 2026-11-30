import { useId, useState, type FormEvent } from "react";
import type { Interview, InterviewEdit } from "./api.ts";
import { message } from "./words.ts";

const KINDS = ["recruiter screen", "technical", "team and values", "case study", "final", "offer talk"];

const text = (n: number | null): string => (n === null ? "" : String(n));
const whole = (s: string): number | null => {
  const n = Math.round(Number(s));
  return s.trim() === "" || !Number.isFinite(n) ? null : n;
};

/**
 * The interview of a card: date, time, length, round of rounds, kind, place. Used by the Pipeline card's panel and by the
 * prep list ("set a date"). Saving a date is what makes golem build the pack, so the form says so. `onSave` rejects with the
 * server's reason, which shows under the fields.
 */
export function InterviewForm({ value, onSave, onCancel, dateOnly = false, id }: { value: Interview | null; onSave: (edit: InterviewEdit) => Promise<void>; onCancel?: () => void; dateOnly?: boolean; id: string }) {
  const [date, setDate] = useState(value?.date ?? "");
  const [time, setTime] = useState(value?.time ?? "");
  const [minutes, setMinutes] = useState(text(value?.minutes ?? null));
  const [round, setRound] = useState(text(value?.round ?? null));
  const [rounds, setRounds] = useState(text(value?.rounds ?? null));
  const [kind, setKind] = useState(value?.kind ?? "");
  const [place, setPlace] = useState(value?.place ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const kinds = useId();
  const dirty = date !== (value?.date ?? "") || time !== (value?.time ?? "") || minutes !== text(value?.minutes ?? null) || round !== text(value?.round ?? null) || rounds !== text(value?.rounds ?? null) || kind !== (value?.kind ?? "") || place !== (value?.place ?? "");
  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setState("idle");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (state === "saving") return;
    setState("saving");
    setError(null);
    const edit: InterviewEdit = dateOnly
      ? { interviewDate: date || null }
      : { interviewDate: date || null, interviewTime: time || null, interviewMinutes: whole(minutes), interviewRound: whole(round), interviewRounds: whole(rounds), interviewKind: kind.trim(), interviewPlace: place.trim() };
    onSave(edit).then(
      () => setState("saved"),
      (err: unknown) => {
        setError(message(err));
        setState("idle");
      },
    );
  };
  return (
    <form className="pr-iform" onSubmit={submit} aria-label="The interview">
      <div className="pr-ifields">
        <label className="pr-lbl">
          Date
          <input className="pr-in" type="date" value={date} onChange={(e) => touch(setDate)(e.target.value)} />
        </label>
        {dateOnly ? null : (
          <>
            <label className="pr-lbl">
              Time
              <input className="pr-in" type="time" value={time} onChange={(e) => touch(setTime)(e.target.value)} />
            </label>
            <label className="pr-lbl">
              Length, minutes
              <input className="pr-in" type="number" min={5} max={600} step={5} inputMode="numeric" value={minutes} placeholder="60" onChange={(e) => touch(setMinutes)(e.target.value)} />
            </label>
            <div className="pr-lbl" role="group" aria-label="Round">
              <span aria-hidden="true">Round</span>
              <span className="pr-rounds">
                <input className="pr-in" type="number" min={1} max={20} inputMode="numeric" aria-label="Round number" value={round} placeholder="2" onChange={(e) => touch(setRound)(e.target.value)} />
                <span aria-hidden="true">of</span>
                <input className="pr-in" type="number" min={1} max={20} inputMode="numeric" aria-label="Number of rounds" value={rounds} placeholder="3" onChange={(e) => touch(setRounds)(e.target.value)} />
              </span>
            </div>
            <label className="pr-lbl">
              Kind
              <input className="pr-in" list={kinds} value={kind} placeholder="technical" maxLength={60} onChange={(e) => touch(setKind)(e.target.value)} />
              <datalist id={kinds}>
                {KINDS.map((k) => (
                  <option key={k} value={k} />
                ))}
              </datalist>
            </label>
            <label className="pr-lbl pr-wide">
              Place
              <input className="pr-in" value={place} placeholder="online, or an address" maxLength={200} onChange={(e) => touch(setPlace)(e.target.value)} />
            </label>
          </>
        )}
      </div>
      <p className="pr-note" id={`${id}-note`}>
        {dateOnly ? "Give it a date and golem builds the prep pack. The rest you can add later, on the pipeline card." : "The place stays on this Mac: golem never gets it. With a date, golem builds the prep pack."}
      </p>
      <div className="pr-row">
        <button type="submit" className="pr-btn p" aria-describedby={`${id}-note`}>
          {state === "saving" ? "Saving…" : dateOnly ? "Set the date" : "Save the interview"}
        </button>
        {onCancel ? (
          <button type="button" className="pr-lnk" onClick={onCancel}>
            cancel
          </button>
        ) : null}
        <span className="pr-saved" role="status">
          {state === "saved" && !dirty ? "saved" : ""}
        </span>
      </div>
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
