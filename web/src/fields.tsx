import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { LEVELS, searchPlaces, SCOPES, type CvEvidence, type Level, type PlaceHit, type Profile, type Scope } from "./api.ts";
import { SkillRows, unified } from "./cv-experience.tsx";

/** A list of short phrases: type one and press Enter (or Add), remove one with its x. */
export function ChipsField({ label, items, onChange, hint }: { label: string; items: string[]; onChange: (items: string[]) => void; hint?: string }) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const add = () => {
    const t = draft.trim().replace(/\s+/g, " ");
    if (t && !items.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...items, t]);
    setDraft("");
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="chips">
        {items.map((x) => (
          <span className="tag chip" key={x}>
            {x}
            <button type="button" aria-label={`remove ${x}`} onClick={() => onChange(items.filter((y) => y !== x))}>
              ×
            </button>
          </span>
        ))}
        <input id={id} className="inp chipin" value={draft} placeholder={items.length ? "add another" : (hint ?? "type, then Enter")} onChange={(e) => setDraft(e.target.value)} onKeyDown={key} onBlur={add} />
      </div>
    </div>
  );
}

/** What the person wants next: a few lines of free text, optional. */
export function NextField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>What I want next (optional)</label>
      <textarea id={id} className="inp" rows={3} maxLength={600} value={value} placeholder="Hands-on work on AI products in a small team. No pure management. Not interested in data labelling jobs." onChange={(e) => onChange(e.target.value)} />
      <p className="cmt">// what you want to do next and what you are done with. golem reads it with every posting.</p>
    </div>
  );
}

/** The levels a person looks for: more than one allowed. */
export function LevelPick({ value, onChange }: { value: Level[]; onChange: (v: Level[]) => void }) {
  return (
    <div className="field">
      <span className="lab" id="level-label">
        Level
      </span>
      <div className="scope" role="group" aria-labelledby="level-label">
        {LEVELS.map((l) => (
          <button key={l} type="button" className={value.includes(l) ? "on" : undefined} aria-pressed={value.includes(l)} onClick={() => onChange(LEVELS.filter((x) => (x === l ? !value.includes(l) : value.includes(x))))}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The fields of a profile: what golem read, or what the person types. The skills are the rows (depth, last year used), the one list
 * the profile's plain skills follow; a removal sticks. The years of work stay here and are not sent to golem.
 */
export function ProfileFields({ profile, experience, onChange }: { profile: Profile; experience: CvEvidence; onChange: (p: Profile, e: CvEvidence) => void }) {
  const one = unified(profile, experience);
  const set = (patch: Partial<Profile>) => onChange({ ...one.profile, ...patch }, one.experience);
  const rows = (e: CvEvidence) => onChange({ ...one.profile, skills: e.skills.map((r) => r.name).filter((n) => n.trim() !== "") }, e);
  const years = useId();
  return (
    <>
      <ChipsField label="Roles you want" items={profile.roles} onChange={(roles) => set({ roles })} hint="data engineer" />
      <LevelPick value={profile.levels} onChange={(levels) => set({ levels })} />
      <NextField value={profile.next} onChange={(next) => set({ next })} />
      <div className="field">
        <span className="lab">Skills</span>
        <SkillRows value={one.experience} onChange={rows} />
      </div>
      <div className="field">
        <label htmlFor={years}>Years of work</label>
        <input id={years} className="inp short" type="number" min={0} max={70} value={profile.years} onChange={(e) => set({ years: Math.min(70, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
        <p className="cmt">// for you only; not sent to golem.</p>
      </div>
      <ChipsField label="Languages" items={profile.languages} onChange={(languages) => set({ languages })} hint="English" />
      <ChipsField label="Wishes" items={profile.wishes} onChange={(wishes) => set({ wishes })} hint="remote, a small team" />
      <ChipsField label="Never" items={profile.avoid} onChange={(avoid) => set({ avoid })} hint="weekly on-call" />
    </>
  );
}

/** A search box over the bundled gazetteer. The value is the home place string the server reads back. */
export function PlaceSearch({ value, onChange, label = "Where do you live?" }: { value: string; onChange: (place: string) => void; label?: string }) {
  const id = useId();
  const [hits, setHits] = useState<PlaceHit[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || value.trim().length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      searchPlaces(value).then(
        (h) => alive && setHits(h),
        () => alive && setHits([]),
      );
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [value, open]);
  const shown = open && value.trim().length >= 2 ? hits : [];
  return (
    <div className="field place">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="inp"
        autoComplete="off"
        placeholder="Brno, Prague, Vienna…"
        value={value}
        onChange={(e) => {
          setOpen(true);
          onChange(e.target.value);
        }}
      />
      {shown.length ? (
        <ul className="sugg" aria-label="Places">
          {shown.map((h) => (
            <li key={h.place}>
              <button
                type="button"
                onClick={() => {
                  onChange(h.place);
                  setOpen(false);
                }}
              >
                {h.city} <span className="faint">{h.country ?? h.cc}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ScopePick({ value, onChange }: { value: Scope; onChange: (s: Scope) => void }) {
  return (
    <div className="field">
      <span className="lab" id="scope-label">
        How far should newMonday look?
      </span>
      <div className="scope" role="group" aria-labelledby="scope-label">
        {SCOPES.map((o) => (
          <button key={o.key} type="button" className={o.key === value ? "on" : undefined} aria-pressed={o.key === value} onClick={() => onChange(o.key)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const MAX_FILE = 400_000;

const readText = (f: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("the file could not be read"));
    r.readAsText(f);
  });

/** The CV: paste its text, or choose a .txt or .md file. PDF is said to come later; nothing here reads one. */
export function CvInput({ text, name, onChange, disabled }: { text: string; name: string; onChange: (text: string, name: string) => void; disabled?: boolean }) {
  const area = useId();
  const file = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const choose = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.(txt|md|markdown)$/i.test(f.name)) {
      setProblem(/\.pdf$/i.test(f.name) ? "PDF comes later. For now open it, copy the text and paste it here, or save it as .txt." : "Only .txt and .md files can be read. Paste the text instead.");
      return;
    }
    if (f.size > MAX_FILE) {
      setProblem("That file is too large for a CV. Paste the part that matters.");
      return;
    }
    setProblem(null);
    onChange(await readText(f), f.name);
  };
  return (
    <div className="field">
      <label htmlFor={area}>Your CV</label>
      <textarea id={area} className="inp cv" rows={9} disabled={disabled} placeholder="Paste the text of your CV here." value={text} onChange={(e) => onChange(e.target.value, name && e.target.value ? name : "")} />
      <div className="row filerow">
        <label htmlFor={file} className="lnk">
          or choose a .txt or .md file
        </label>
        <input id={file} className="sr" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" disabled={disabled} onChange={(e) => void choose(e.target.files?.[0])} />
        {name ? <span className="faint">{name}</span> : null}
      </div>
      <p className="cmt">// PDF comes later: copy its text and paste it. contact details are taken out before golem sees the text; the original stays on this machine.</p>
      {problem ? (
        <p className="steps bad" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
