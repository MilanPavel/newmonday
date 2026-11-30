import { useState, type MouseEvent } from "react";
import type { CvEntry, CvEvidence, CvSkill, Depth, Kind, Profile } from "./api.ts";

export const KIND_LABEL: Record<Kind, string> = { "hands-on": "hands-on", lead: "lead", management: "management", research: "research" };
export const DEPTH_LABEL: Record<Depth, string> = { daily: "daily work", worked: "worked with", basics: "basics" };
const thisYear = () => new Date().getFullYear();
const validYear = (n: number) => Number.isInteger(n) && n >= 1950 && n <= 2100;

/** A text box that keeps what is typed and hands it over when the person leaves it or presses Enter. */
type BoxProps = { value: string; onCommit: (v: string) => void; label: string; className?: string; placeholder?: string };
const Box = (p: BoxProps) => <TypedBox key={p.value} {...p} />;
function TypedBox({ value, onCommit, label, className = "pf-in", placeholder }: BoxProps) {
  const [text, setText] = useState(value);
  return <input className={className} aria-label={label} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onCommit(text)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

const years = (e: CvEntry) => `${e.from}–${e.to ?? "now"}`;

/** "Your CV", the part that holds what golem read: dated experience. Every line can be corrected; a corrected or added line wins over the CV. */
export function CvExperience({ value, onChange }: { value: CvEvidence; onChange: (v: CvEvidence) => void }) {
  const setEntry = (i: number, patch: Partial<CvEntry>) => onChange({ ...value, entries: value.entries.map((e, j) => (j === i ? { ...e, ...patch, edited: true } : e)) });
  const addEntry = () => onChange({ ...value, entries: [{ what: "", employer: "", tech: [], from: thisYear(), to: null, kind: "hands-on", edited: true }, ...value.entries] });
  const hid = value.hidden ?? { entries: [], skills: [] };
  const hiddenN = hid.entries.length;
  // A line read from the CV that is removed is hidden, so a re-read does not bring it back; a line of the person's own is simply dropped.
  const dropEntry = (i: number) => {
    const e = value.entries[i]!;
    onChange({ ...value, entries: value.entries.filter((_, j) => j !== i), ...(e.edited ? {} : { hidden: { ...hid, entries: [...hid.entries, e] } }) });
  };
  const showAgain = () => {
    onChange({ ...value, entries: [...value.entries, ...hid.entries].sort((a, b) => b.from - a.from), hidden: { entries: [], skills: hid.skills } });
  };
  const goSkills = (e: MouseEvent) => {
    e.preventDefault();
    document.getElementById("pf-skills")?.scrollIntoView?.({ block: "start" });
  };
  const empty = value.entries.length === 0;
  return (
    <div className="pf-xp">
      <h3>What golem read in it</h3>
      {empty ? (
        <p className="pf-hint first">Nothing yet. Press “Read it again” and golem lists the jobs in your CV with their years and technologies; you correct what it got wrong. You can also add lines yourself.</p>
      ) : (
        <p className="pf-hint first">Lines you change or add are yours: reading the CV again keeps them. The skills they give are in <a href="#p-you" onClick={goSkills}>About you</a>.</p>
      )}

      <div className="pf-xp-head">
        <h4>Experience</h4>
        <button type="button" className="pf-btn" onClick={addEntry}>
          Add a line
        </button>
      </div>
      {value.entries.length ? (
        <ul className="pf-xp-list" aria-label="Experience">
          {value.entries.map((e, i) => (
            <li key={i} className={e.edited ? "mine" : undefined}>
              <div className="xa">
                <Box className="pf-in" label={`What you did, line ${i + 1}`} placeholder="what you did" value={e.what} onCommit={(what) => setEntry(i, { what })} />
                <Box label={`Employer, line ${i + 1}`} placeholder="employer" value={e.employer} onCommit={(employer) => setEntry(i, { employer })} />
                <button type="button" className="pf-x" aria-label={`Remove the line ${years(e)}`} onClick={() => dropEntry(i)}>
                  ×
                </button>
              </div>
              <div className="xb">
                <Box label={`Technologies, line ${i + 1}`} placeholder="technologies, comma between" value={e.tech.join(", ")} onCommit={(t) => setEntry(i, { tech: [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))] })} />
                <label>
                  <span>From</span>
                  <Box className="pf-in yr" label={`From year, line ${i + 1}`} value={String(e.from)} onCommit={(v) => validYear(Number(v)) && setEntry(i, { from: Number(v), to: e.to !== null && e.to < Number(v) ? Number(v) : e.to })} />
                </label>
                <label>
                  <span>To</span>
                  <Box className="pf-in yr" label={`To year, line ${i + 1}`} placeholder="now" value={e.to === null ? "" : String(e.to)} onCommit={(v) => (v.trim() === "" ? setEntry(i, { to: null }) : validYear(Number(v)) && Number(v) >= e.from && setEntry(i, { to: Number(v) }))} />
                </label>
                <select className="pf-in short" aria-label={`Kind of work, line ${i + 1}`} value={e.kind} onChange={(ev) => setEntry(i, { kind: ev.target.value as Kind })}>
                  {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
                <span className="src">{e.edited ? "yours" : "CV"}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {hiddenN > 0 ? (
        <p className="pf-hint">
          {hiddenN} line{hiddenN === 1 ? "" : "s"} you removed ·{" "}
          <button type="button" className="lnk" onClick={showAgain}>
            show them
          </button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The one place for skills (22.25.2): rows with depth and the last year used, from the CV or typed by hand, each editable.
 * A skill typed here is a "basics" row until its depth is changed. A line read from the CV that is removed is hidden, so a re-read does not bring it back.
 */
export function SkillRows({ value, onChange }: { value: CvEvidence; onChange: (v: CvEvidence) => void }) {
  const [typed, setTyped] = useState("");
  const setSkill = (i: number, patch: Partial<CvSkill>) => onChange({ ...value, skills: value.skills.map((s, j) => (j === i ? { ...s, ...patch, edited: true } : s)) });
  const hid = value.hidden ?? { entries: [], skills: [] };
  const add = () => {
    const name = typed.trim().replace(/\s+/g, " ");
    setTyped("");
    if (!name || value.skills.some((s) => s.name.toLowerCase() === name.toLowerCase())) return;
    onChange({ ...value, skills: [...value.skills, { name, depth: "basics", last: null, edited: true }], hidden: { entries: hid.entries, skills: hid.skills.filter((s) => s.name.toLowerCase() !== name.toLowerCase()) } });
  };
  const dropSkill = (i: number) => {
    const s = value.skills[i]!;
    onChange({ ...value, skills: value.skills.filter((_, j) => j !== i), ...(s.edited ? {} : { hidden: { ...hid, skills: [...hid.skills, s] } }) });
  };
  const showAgain = () => onChange({ ...value, skills: [...value.skills, ...hid.skills], hidden: { entries: hid.entries, skills: [] } });
  return (
    <div className="pf-skills" id="pf-skills">
      <form
        className="pf-skadd"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="pf-in" aria-label="Add a skill" placeholder="add a skill, then Enter" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className="pf-btn">
          Add
        </button>
      </form>
      {value.skills.length ? (
        <table className="pf-sk" aria-label="Skills with depth and last year used">
          <thead>
            <tr>
              <th>Skill</th>
              <th>Depth</th>
              <th>Last used</th>
              <th>From</th>
              <th>
                <span className="sr">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {value.skills.map((s, i) => (
              <tr key={i}>
                <td>
                  <Box label={`Skill ${i + 1}`} placeholder="skill" value={s.name} onCommit={(name) => name.trim() && setSkill(i, { name: name.trim() })} />
                </td>
                <td>
                  <select className="pf-in short" aria-label={`Depth of ${s.name || `skill ${i + 1}`}`} value={s.depth} onChange={(ev) => setSkill(i, { depth: ev.target.value as Depth })}>
                    {(Object.keys(DEPTH_LABEL) as Depth[]).map((d) => (
                      <option key={d} value={d}>
                        {DEPTH_LABEL[d]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <Box className="pf-in yr" label={`Last year ${s.name || `skill ${i + 1}`} was used`} placeholder="—" value={s.last === null ? "" : String(s.last)} onCommit={(v) => (v.trim() === "" ? setSkill(i, { last: null }) : validYear(Number(v)) && setSkill(i, { last: Number(v) }))} />
                </td>
                <td className="src">{s.edited ? "you" : "CV"}</td>
                <td>
                  <button type="button" className="pf-x" aria-label={`Remove ${s.name || `skill ${i + 1}`}`} onClick={() => dropSkill(i)}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {hid.skills.length > 0 ? (
        <p className="pf-hint">
          {hid.skills.length} skill{hid.skills.length === 1 ? "" : "s"} you removed ·{" "}
          <button type="button" className="lnk" onClick={showAgain}>
            show them
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** Skills are one list: the rows are the truth and the profile's plain list is their names. A listed name without a row gets a "basics" row. */
export function unified(profile: Profile, experience: CvEvidence): { profile: Profile; experience: CvEvidence } {
  const rows = [...experience.skills];
  const hidden = experience.hidden?.skills ?? [];
  for (const name of profile.skills) {
    const k = name.toLowerCase();
    if (!rows.some((r) => r.name.toLowerCase() === k) && !hidden.some((r) => r.name.toLowerCase() === k)) rows.push({ name, depth: "basics", last: null, edited: true });
  }
  return { profile: { ...profile, skills: rows.map((r) => r.name) }, experience: { ...experience, skills: rows } };
}
