import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, LEVELS, SCOPES, type CvEvidence, type Level, type Profile, type Scope, type Stats } from "./api.ts";
import { useIsAdmin } from "./role.ts";
import { CvExperience, SkillRows, unified } from "./cv-experience.tsx";
import { CvInput } from "./fields.tsx";
import { RunSteps, useIntake } from "./intake.tsx";
import { fetchMapInfo, mapTilesText, type MapInfo } from "./map-api.ts";
import { deleteEverything, fetchCities, fetchCvSeen, fetchDataInfo, fetchExport, fetchImpact, fetchProfileFull, saveProfileFull, setGeocoder, type City, type CvSeen, type DataInfo, type Impact, type ProfileEdit, type ProfileFull } from "./profile-api.ts";
import { bytesOf, ChipRow, fmt, hh, Modal, nextRun, PlaceBox, RadiusMap, Range, reading, Row, shortDate, useLeaveGuard } from "./profile-ui.tsx";
import "./profile.css";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- the draft: what is on the page, against what is saved -----------------------------------------------------------

type Draft = { profile: Profile; home: string; scope: Scope; radius: number; hour: number; budget: number; searches: number; experience: CvEvidence; sendEmployers: boolean; day: { start: string; end: string; zone: string } };

const draftOf = (v: ProfileFull): Draft => ({ profile: v.profile, home: v.home.place, scope: v.home.scope, radius: v.home.radiusKm, hour: v.night.hour, budget: v.night.budget, searches: v.night.mcpSearches, experience: v.experience, sendEmployers: v.sendEmployers, day: { start: v.workingDay.start, end: v.workingDay.end, zone: v.workingDay.timeZoneIsDefault ? "" : v.workingDay.timeZone } });

type Key = "roles" | "skills" | "years" | "next" | "levels" | "belowLevel" | "languages" | "wishes" | "avoid" | "home" | "scope" | "radius" | "hour" | "budget" | "searches" | "experience" | "employers" | "day";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const PROFILE_KEYS = ["roles", "skills", "years", "next", "levels", "belowLevel", "languages", "wishes", "avoid"] as const;
/** The skill rows and the lines the person removed from them; the other half of the CV evidence is the experience. */
const skillPart = (e: CvEvidence) => [e.skills, e.hidden?.skills ?? []];
const entryPart = (e: CvEvidence) => [e.entries, e.hidden?.entries ?? []];

/** The fields that differ from what is saved: one change each, as the bar counts them. */
export function changesOf(d: Draft, s: Draft): Key[] {
  const out: Key[] = PROFILE_KEYS.filter((k) => (k === "skills" ? !same(skillPart(d.experience), skillPart(s.experience)) || !same(d.profile.skills, s.profile.skills) : !same(d.profile[k], s.profile[k])));
  if (d.home.trim() !== s.home.trim()) out.push("home");
  if (d.scope !== s.scope) out.push("scope");
  if (d.radius !== s.radius) out.push("radius");
  if (d.hour !== s.hour) out.push("hour");
  if (d.budget !== s.budget) out.push("budget");
  if (d.searches !== s.searches) out.push("searches");
  if (!same(entryPart(d.experience), entryPart(s.experience))) out.push("experience");
  if (d.sendEmployers !== s.sendEmployers) out.push("employers");
  if (!same(d.day, s.day)) out.push("day");
  return out;
}

/** What saving these changes does, in the words of the page. */
export function savingDoes(keys: Key[]): string {
  const any = (ks: readonly Key[]) => keys.some((k) => ks.includes(k));
  const parts = [any(["roles", "home", "radius"]) ? "sorts every posting again" : "", any(PROFILE_KEYS) ? "marks older scores “old”" : "", any(["hour", "budget", "searches"]) ? "sets the next night shift" : "", any(["scope"]) ? "changes the default look" : "", any(["day"]) ? "changes the hours you share with remote teams" : "", any(["experience", "employers"]) ? "keeps your CV lines and privacy choice" : ""].filter(Boolean);
  if (!parts.length) return "";
  return `saving ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}`;
}

const SCOPE_PHRASE = (scope: Scope, country: string): string => (scope === "near" ? "near you" : scope === "country" ? `in ${country}` : scope === "europe" ? "in Europe" : "anywhere");

/** "Czechia" from "Brno, Czechia"; "your country" when the place names none. */
const countryOf = (place: string): string => {
  const last = place.includes(",") ? place.split(",").at(-1)?.trim() : "";
  return last || "your country";
};

// ---- sections --------------------------------------------------------------------------------------------------------

const SECTIONS = [
  { id: "p-you", label: "About you" },
  { id: "p-where", label: "Where and how far" },
  { id: "p-day", label: "Working day" },
  { id: "p-cv", label: "Your CV" },
  { id: "p-night", label: "Night shift" },
  { id: "p-data", label: "Privacy and data" },
] as const;

function Section({ id, title, lead, children }: { id: string; title: string; lead: ReactNode; children: ReactNode }) {
  return (
    <section className="pf-sec" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      <p className="pf-lead">{lead}</p>
      {children}
    </section>
  );
}

function Reading({ saved, rows, pending }: { saved: Profile; rows: CvEvidence["skills"]; pending: boolean }) {
  const segs = reading(saved, rows);
  return (
    <div className="pf-reads" aria-label="golem's reading of you">
      {segs.length ? (
        <p>
          {segs.map((s, i) => (s.b ? <b key={i}>{s.text}</b> : <span key={i}>{s.text}</span>))}
        </p>
      ) : (
        <p className="none">Nothing to read yet. Add the roles you want and a few skills, and golem has something to go on.</p>
      )}
      <small>golem's one-line reading of the saved fields below{pending ? "; it changes when you save" : "; it updates when you save"}.</small>
    </div>
  );
}

function ImpactLine({ impact, draft, saved, country }: { impact: Impact | null; draft: Draft; saved: Draft; country: string }) {
  if (!impact) return <p className="pf-impact" role="status">Counting the postings your roles pick out…</p>;
  const e = impact.edited;
  const diff = e.yourKind - impact.saved.yourKind;
  return (
    <p className="pf-impact" role="status">
      Your roles make <b>{fmt(e.yourKind)}</b> of the <b>{fmt(e.inArea)}</b> postings {SCOPE_PHRASE(draft.scope, country)} “your kind”.{" "}
      {draft.budget > 0 ? (
        <>
          Tonight golem scores the best <b>{draft.budget}</b> of them that are new.
        </>
      ) : (
        <>Scoring is off, so golem scores nothing at night.</>
      )}
      {draft.profile.levels.length ? (
        <>
          {" "}
          Level: <b>{draft.profile.levels.join(", ")}</b>
          {draft.profile.belowLevel ? "; roles below it stay in, with a note." : "; roles below it are left out of the brief."}
        </>
      ) : null}
      {diff !== 0 && (changesOf(draft, saved).some((k) => ["roles", "home", "radius", "scope"].includes(k))) ? (
        <span className="delta">
          {" "}
          Saved now: {fmt(impact.saved.yourKind)} ({diff > 0 ? "+" : "−"}
          {fmt(Math.abs(diff))} with this edit).
        </span>
      ) : null}
    </p>
  );
}

function AboutYou({ view, draft, set, impact, country }: { view: ProfileFull; draft: Draft; set: (p: Partial<Draft>) => void; impact: Impact | null; country: string }) {
  const p = draft.profile;
  const edit = (patch: Partial<Profile>) => set({ profile: { ...p, ...patch } });
  // The skill rows are the one list; the profile's plain list is kept as their names.
  const rows = (experience: CvEvidence) => set({ experience, profile: { ...p, skills: experience.skills.map((r) => r.name).filter((n) => n.trim() !== "") } });
  const levels = (l: Level) => edit({ levels: p.levels.includes(l) ? p.levels.filter((x) => x !== l) : LEVELS.filter((x) => x === l || p.levels.includes(x)) });
  return (
    <Section id="p-you" title="About you" lead="What golem read from your CV, then what you changed. Each line here is sent to golem with every posting it scores, except the years of work.">
      <Reading saved={view.profile} rows={view.experience.skills} pending={!same(view.profile, p) || !same(view.experience.skills, draft.experience.skills)} />
      <ChipRow label="Roles you want" items={p.roles} onChange={(roles) => edit({ roles })} hint="add, then Enter" />
      <Row label="Level">
        <div className="pf-seg multi" role="group" aria-label="The levels you look for">
          {LEVELS.map((l) => (
            <button key={l} type="button" aria-pressed={p.levels.includes(l)} className={p.levels.includes(l) ? "on" : undefined} onClick={() => levels(l)}>
              {l}
            </button>
          ))}
        </div>
        <label className="pf-switch">
          <input type="checkbox" checked={p.belowLevel} onChange={(e) => edit({ belowLevel: e.target.checked })} />
          <span>also show roles below my level</span>
        </label>
        <p className="pf-hint nom">{p.levels.length ? "More than one is fine. A role above or below your level gets a note; with the switch off, roles below it are left out." : "Pick the levels you look for, or none to leave it open."}</p>
      </Row>
      <Row label="What I want next" htmlFor="pf-next">
        <textarea id="pf-next" className="pf-in pf-next" rows={3} maxLength={600} value={p.next} placeholder="Hands-on work on AI products in a small team. No pure management. Not interested in data labelling jobs." onChange={(e) => edit({ next: e.target.value })} />
        <p className="pf-hint nom">What you want to do next and what you are done with, in a few lines. golem reads it with every posting.</p>
      </Row>
      <Row label="Skills" htmlFor="pf-skills">
        <p className="pf-hint nom first">With depth and the year last used. golem fills this from your CV and you correct it; a skill you type here starts as “basics”.</p>
        <SkillRows value={draft.experience} onChange={rows} />
      </Row>
      <Row label="Years of work" htmlFor="pf-years">
        <input id="pf-years" className="pf-in short" type="number" min={0} max={70} value={p.years} onChange={(e) => edit({ years: Math.min(70, Math.max(0, Math.round(Number(e.target.value)) || 0)) })} />
        <span className="pf-aside">for you only; not sent to golem</span>
      </Row>
      <ChipRow label="Languages" items={p.languages} onChange={(languages) => edit({ languages })} hint="add, then Enter" />
      <ChipRow label="Wishes" items={p.wishes} onChange={(wishes) => edit({ wishes })} hint="add, then Enter" />
      <ChipRow label="Never" items={p.avoid} onChange={(avoid) => edit({ avoid })} hint="add, then Enter" negative />
      <ImpactLine impact={impact} draft={draft} saved={draftOf(view)} country={country} />
      <p className="pf-hint">A posting counts as “your kind” when its title holds every word of one of your roles.</p>
    </Section>
  );
}

function Where({ view, draft, set, impact, impactFailed, cities }: { view: ProfileFull; draft: Draft; set: (p: Partial<Draft>) => void; impact: Impact | null; impactFailed: string | null; cities: City[] | null }) {
  const country = countryOf(draft.home);
  const home = impact?.home ?? (draft.home === view.home.place && view.home.lat !== null && view.home.lon !== null ? { lat: view.home.lat, lon: view.home.lon } : null);
  const unknown = draft.home.trim() !== "" && impact !== null && !impact.homeKnown;
  const labels: Record<Scope, string> = { near: "near me", country: country === "your country" ? "my country" : country, europe: "Europe", anywhere: "anywhere" };
  return (
    <Section id="p-where" title="Where and how far" lead="Your home is never sent to golem; distances are worked out here.">
      <div className="pf-wgrid">
        <div>
          <PlaceBox value={draft.home} onChange={(home) => set({ home })} />
          {unknown ? <p className="pf-warn">newMonday does not know this place, so it measures from Prague until you pick a city from the list.</p> : null}
          <Row label="“Near” means" htmlFor="pf-radius">
            <Range id="pf-radius" min={5} max={100} step={5} value={draft.radius} onChange={(radius) => set({ radius })} text={`${draft.radius} kilometres`} describedBy="pf-radius-v" />
            <div className="pf-rv" id="pf-radius-v">
              <span>5 km</span>
              <span>
                within <b>{draft.radius} km</b> · <b>{impact ? fmt(impact.edited.near) : "…"}</b> open postings
              </span>
              <span>100 km</span>
            </div>
            {draft.radius > 100 ? <p className="pf-hint">Saved as {draft.radius} km; the slider goes to 100. Move it to change that.</p> : null}
          </Row>
        </div>
        <RadiusMap home={home} place={draft.home} radiusKm={Math.min(100, Math.max(5, draft.radius))} cities={cities} count={impact ? impact.edited.near : null} />
      </div>
      {impactFailed ? <p className="pf-warn" role="alert">The postings could not be counted: {impactFailed}</p> : null}
      <Row label="Look">
        <div className="pf-seg" role="group" aria-label="The default look for Today and Sources">
          {SCOPES.map((o) => (
            <button key={o.key} type="button" aria-pressed={draft.scope === o.key} className={draft.scope === o.key ? "on" : undefined} onClick={() => set({ scope: o.key })}>
              {labels[o.key]}
              <small>{impact ? fmt(impact.scopes[o.key]) : ""}</small>
            </button>
          ))}
        </div>
        <p className="pf-hint">The default for Today and Sources. You can still switch it there for a look.</p>
      </Row>
    </Section>
  );
}

function Cv({ view, draft, cv, refresh, onUse, onExperience }: { view: ProfileFull; draft: Draft; cv: ProfileFull["cv"]; refresh: () => void; onUse: (p: Profile, e: CvEvidence | null) => void; onExperience: (e: CvEvidence) => void }) {
  const intake = useIntake();
  const [replace, setReplace] = useState(false);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [proposal, setProposal] = useState<Profile | null>(null);
  const [seeing, setSeeing] = useState(false);
  const [got, setSeen] = useState<{ key: string; state: "failed"; message: string } | { key: string; state: "ok"; cv: CvSeen | null } | null>(null);
  const { state } = intake;
  const running = state.phase === "running";
  const proposed = proposal ?? (state.phase === "done" ? state.profile : null);
  const stored = cv !== null;
  const open = replace || !stored;
  // The stored CV changes when a new one is read: the text golem sees is asked for again.
  const stamp = `${cv?.chars}|${cv?.storedAt}`;
  const seen: { state: "loading" } | NonNullable<typeof got> = got && got.key === stamp ? got : { state: "loading" };
  useEffect(() => {
    if (!seeing) return;
    let alive = true;
    fetchCvSeen().then(
      (c) => alive && setSeen({ key: stamp, state: "ok", cv: c }),
      (e: unknown) => alive && setSeen({ key: stamp, state: "failed", message: msg(e) }),
    );
    return () => {
      alive = false;
    };
  }, [seeing, stamp]);
  useEffect(() => {
    // A run that ended has stored the CV it was given, whether or not golem answered: show the file as it is now.
    if (state.phase === "done" || state.phase === "failed") refresh();
  }, [state.phase, refresh]);
  const again = () => {
    if (running) return;
    setProposal(null);
    void intake.run(open && text.trim() ? { cv: text, cvName: name } : {});
  };
  const ext = (cv?.name.match(/\.([a-z0-9]{1,4})$/i)?.[1] ?? "cv").toUpperCase();
  const meta = [bytesOf(cv?.bytes ?? 0), shortDate(cv?.storedAt ?? null) ? `stored ${shortDate(cv?.storedAt ?? null)}` : "", shortDate(cv?.readAt ?? null) ? `read by golem ${shortDate(cv?.readAt ?? null)}` : "not read by golem yet", "PDF comes later"].filter(Boolean).join(" · ");
  const proposedExp = state.phase === "done" ? state.experience : null;
  const expChanged = proposedExp !== null && !same(proposedExp, draft.experience);
  const changed = proposed ? PROFILE_FIELDS.filter(([k]) => !same(proposed[k], view.profile[k])) : [];
  const anyChange = changed.length > 0 || expChanged;
  return (
    <Section id="p-cv" title="Your CV" lead="Kept on this machine. golem sees it with contact details taken out, and only when it reads it.">
      {stored ? (
        <div className="pf-cvrow">
          <span className="ic" aria-hidden="true">
            {ext}
          </span>
          <div className="meta">
            <b>{cv.name || "Pasted CV"}</b>
            <small>{meta}</small>
          </div>
          <div className="acts">
            <button type="button" className="pf-btn" aria-expanded={seeing} aria-controls="pf-sees" onClick={() => setSeeing(!seeing)}>
              What golem sees
            </button>
            <button type="button" className="pf-btn" aria-expanded={replace} onClick={() => setReplace(!replace)}>
              Replace
            </button>
            <button type="button" className="pf-btn primary" aria-busy={running} onClick={again}>
              {running ? "Reading…" : "Read it again"}
            </button>
          </div>
        </div>
      ) : (
        <p className="pf-empty">No CV stored yet. Paste it below or choose a file, and golem reads it.</p>
      )}
      {seeing && stored ? (
        <div id="pf-sees" className="pf-sees">
          {seen.state === "loading" ? (
            <p className="pf-hint">Taking the contact details out…</p>
          ) : seen.state === "failed" ? (
            <p className="pf-warn" role="alert">
              The CV could not be shown: {seen.message}
            </p>
          ) : seen.cv ? (
            <>
              <p className="pf-hint first">
                {seen.cv.removed ? `${seen.cv.removed} contact detail${seen.cv.removed === 1 ? "" : "s"} blacked out.` : "No contact details found to black out."} The rest, your name included, is what golem reads. The original stays here.
              </p>
              <pre tabIndex={0} aria-label="The CV as golem sees it">
                {seen.cv.seen.split("[removed]").flatMap((part, i, all) => (i < all.length - 1 ? [part, <s key={i}>[removed]</s>] : [part]))}
              </pre>
            </>
          ) : (
            <p className="pf-hint">There is no stored CV.</p>
          )}
        </div>
      ) : null}
      {open ? (
        <div className="pf-replace">
          <CvInput text={text} name={name} onChange={(t, n) => {
              setText(t);
              setName(n);
            }} disabled={running} />
          {!stored ? (
            <div className="row">
              <button type="button" className="pf-btn primary" aria-busy={running} onClick={again}>
                {running ? "Reading…" : "Read my CV"}
              </button>
            </div>
          ) : (
            <p className="pf-hint">Press “Read it again”: golem reads the new text, and you review what it found before anything is saved.</p>
          )}
        </div>
      ) : null}
      {state.phase !== "idle" ? (
        <div className="pf-run">
          <RunSteps steps={state.steps} running={running} />
          {running ? (
            <button className="lnk" type="button" onClick={intake.stop}>
              Stop
            </button>
          ) : null}
        </div>
      ) : null}
      {state.phase === "failed" ? (
        <p className="pf-warn" role="alert">
          {state.golemDown ? "golem is not reachable. " : "The run failed. "}
          {state.message} Your profile is unchanged, and you can edit it by hand above.
        </p>
      ) : null}
      {proposed ? (
        <div className="pf-review">
          <h3>What golem read this time</h3>
          {anyChange ? (
            <dl>
              {changed.map(([k, label]) => (
                <div key={k}>
                  <dt>{label}</dt>
                  <dd>{k === "years" ? String(proposed.years) : (proposed[k] as string[]).join(", ") || "none"}</dd>
                </div>
              ))}
              {expChanged ? (
                <div>
                  <dt>CV lines</dt>
                  <dd>
                    {proposedExp.entries.length} experience line{proposedExp.entries.length === 1 ? "" : "s"}, {proposedExp.skills.length} skill{proposedExp.skills.length === 1 ? "" : "s"}; your own lines kept
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="pf-hint">It matches your profile. Nothing to change.</p>
          )}
          <div className="row">
            {anyChange ? (
              <button
                type="button"
                className="pf-btn primary"
                onClick={() => {
                  onUse(proposed, proposedExp);
                  setProposal(null);
                  intake.reset();
                }}
              >
                Use these in my profile
              </button>
            ) : null}
            <button
              type="button"
              className="pf-btn"
              onClick={() => {
                setProposal(null);
                intake.reset();
              }}
            >
              {anyChange ? "Keep mine" : "Close"}
            </button>
          </div>
          {anyChange ? <p className="pf-hint">They go into the fields above. Nothing is saved until you press “Save profile”.</p> : null}
        </div>
      ) : null}
      {stored || draft.experience.entries.length || draft.experience.skills.length ? <CvExperience value={draft.experience} onChange={onExperience} /> : null}
    </Section>
  );
}

const PROFILE_FIELDS = [
  ["roles", "Roles"],
  ["skills", "Skills"],
  ["years", "Years of work"],
  ["languages", "Languages"],
  ["wishes", "Wishes"],
  ["avoid", "Never"],
] as const;

/** The working day: the hours a remote team's core hours are measured against, in the zone the day is read in. */
function WorkingDay({ view, draft, set }: { view: ProfileFull; draft: Draft; set: (p: Partial<Draft>) => void }) {
  const d = draft.day;
  const zones = useMemo(() => (typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []), []);
  const edit = (patch: Partial<Draft["day"]>) => set({ day: { ...d, ...patch } });
  const home = view.workingDay.timeZoneIsDefault ? view.workingDay.timeZone : "";
  return (
    <Section id="p-day" title="Working day" lead="The Remote view puts each team's core hours against this day, in your time. It never leaves this machine.">
      <Row label="Starts at" htmlFor="pf-day-start">
        <input id="pf-day-start" className="pf-in short" type="time" value={d.start} onChange={(e) => edit({ start: e.target.value })} />
      </Row>
      <Row label="Ends at" htmlFor="pf-day-end">
        <input id="pf-day-end" className="pf-in short" type="time" value={d.end} onChange={(e) => edit({ end: e.target.value })} />
      </Row>
      <Row label="Time zone" htmlFor="pf-day-zone">
        <input id="pf-day-zone" className="pf-in" list="pf-zones" value={d.zone} placeholder={home || "Europe/Prague"} autoComplete="off" onChange={(e) => edit({ zone: e.target.value.trim() })} />
        <datalist id="pf-zones">
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <span className="pf-aside">{d.zone ? "the zone you typed" : `empty: the zone of your home${home ? ` (${home})` : ""}`}</span>
      </Row>
      <p className="pf-aside">
        The Remote view: <a href="#today/remote">Jobs, Remote</a>.
      </p>
    </Section>
  );
}

function Night({ draft, set }: { draft: Draft; set: (p: Partial<Draft>) => void }) {
  const admin = useIsAdmin();
  return (
    <Section id="p-night" title="Night shift" lead="Each night newMonday reads the feeds, then golem scores the best new postings and writes the brief.">
      {admin ? (
        <p className="pf-aside">
          What the run is doing now, its steps and these limits: <a href="#admin/run">Admin, Runs and log</a>.
        </p>
      ) : null}
      <Row label="Runs at" htmlFor="pf-hour">
        <select id="pf-hour" className="pf-in short" value={draft.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {hh(h)}
            </option>
          ))}
        </select>
        <span className="pf-aside">next: {nextRun(draft.hour)} · the feeds are read even with scoring off</span>
      </Row>
      <Row label="Scores at most" htmlFor="pf-budget">
        <Range id="pf-budget" min={0} max={60} step={1} value={draft.budget} onChange={(budget) => set({ budget })} text={draft.budget ? `${draft.budget} postings a night` : "scoring off"} describedBy="pf-budget-v" />
        <div className="pf-rv" id="pf-budget-v">
          <span>off</span>
          <span>{draft.budget ? <><b>{draft.budget} posting{draft.budget === 1 ? "" : "s"}</b> a night</> : <b>scoring off</b>}</span>
          <span>60</span>
        </div>
      </Row>
      <Row label="Searches a day" htmlFor="pf-searches">
        <Range id="pf-searches" min={0} max={6} step={1} value={draft.searches} onChange={(searches) => set({ searches })} text={draft.searches ? `${draft.searches} searches a day on each job site` : "job-site searches off"} describedBy="pf-searches-v" />
        <div className="pf-rv" id="pf-searches-v">
          <span>off</span>
          <span>{draft.searches ? <><b>{draft.searches} search{draft.searches === 1 ? "" : "es"}</b> a day on each job site</> : <b>job-site searches off</b>}</span>
          <span>6</span>
        </div>
      </Row>
    </Section>
  );
}

const GOES: [boolean, string][] = [
  [true, "your profile fields above, to golem"],
  [true, "your CV lines (what you did, technologies, years), without employer names unless you keep them"],
  [false, "your CV's contact details"],
  [true, "each posting's text, to golem"],
  [false, "your home place"],
  [true, "your answers in a rehearsal, to golem"],
  [false, "anything to a company"],
];

function countLine(g: DataInfo["goes"]): { text: string }[] {
  const n = (k: number, one: string, many: string) => ({ text: k === 1 ? `1 ${one}` : `${fmt(k)} ${many}` });
  return [
    { text: g.profile ? "your profile, with its versions" : "your profile (none yet)" },
    { text: g.cv ? "your CV" : "your CV (none stored)" },
    n(g.matches, "scored match", "scored matches"),
    n(g.applications, "application, with its history", "applications, with their history"),
    n(g.drafts, "draft", "drafts"),
    n(g.prepPacks, "prep pack", "prep packs"),
    n(g.stories, "story", "stories"),
    n(g.debriefs, "debrief", "debriefs"),
    n(g.rehearsals, "rehearsal", "rehearsals"),
    n(g.finds, "posting your own searches found", "postings your own searches found"),
    { text: "your settings: the night shift, the home, the look" },
  ];
}

function DeleteDialog({ info, onClose, onDone }: { info: DataInfo | null; onClose: () => void; onDone: () => void }) {
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (typed.trim().toLowerCase() !== "delete everything") {
      setProblem("Type delete everything, exactly, to confirm.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await deleteEverything(typed);
      onDone();
    } catch (e) {
      setProblem(msg(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Delete everything?" onClose={onClose}>
      <p>This empties what newMonday keeps about you, on this machine. It cannot be undone. Export first if you want a copy.</p>
      <h3>Goes</h3>
      {info ? (
        <ul className="pf-gone">
          {countLine(info.goes).map((l) => (
            <li key={l.text}>{l.text}</li>
          ))}
        </ul>
      ) : (
        <p className="pf-hint">Counting what is stored…</p>
      )}
      <h3>Stays</h3>
      <p className="pf-hint nom">The public job postings the feeds read, and the list of companies newMonday follows. Nothing was ever yours in them.</p>
      <p className="pf-hint nom">Afterwards newMonday starts at the first run again.</p>
      <label htmlFor="pf-confirm" className="pf-confirm">
        Type <b>delete everything</b> to confirm
      </label>
      <input id="pf-confirm" className="pf-in" value={typed} autoComplete="off" onChange={(e) => {
          setTyped(e.target.value);
          setProblem(null);
        }} onKeyDown={(e) => e.key === "Enter" && void go()} />
      {problem ? (
        <p className="pf-warn" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="pf-dlg-acts">
        <button type="button" className="pf-btn" data-autofocus onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="pf-btn danger" aria-busy={busy} onClick={() => void go()}>
          {busy ? "Deleting…" : "Delete everything"}
        </button>
      </div>
    </Modal>
  );
}

function Data({ stats, live, onDeleted, draft, set }: { stats: Stats; live: boolean; onDeleted: () => void; draft: Draft; set: (p: Partial<Draft>) => void }) {
  const [info, setInfo] = useState<DataInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tiles, setTiles] = useState<MapInfo["tiles"] | "failed" | null>(null);
  const [geo, setGeo] = useState<{ busy: boolean; text: string | null; bad: boolean }>({ busy: false, text: null, bad: false });
  const [exp, setExp] = useState<{ busy: boolean; text: string | null; bad: boolean }>({ busy: false, text: null, bad: false });
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchDataInfo().then(
      (i) => alive && setInfo(i),
      (e: unknown) => alive && setFailed(msg(e)),
    );
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    fetchMapInfo().then(
      (m) => alive && setTiles(m.tiles),
      () => alive && setTiles("failed"),
    );
    return () => {
      alive = false;
    };
  }, []);
  const choose = async (g: "nominatim" | "off") => {
    if (info?.geocoder === g) return;
    setGeo({ busy: true, text: null, bad: false });
    try {
      const now = await setGeocoder(g);
      setInfo((i) => (i ? { ...i, geocoder: now } : i));
      setGeo({ busy: false, text: now === "off" ? "Saved. No address is looked up now." : "Saved. Office addresses are looked up on OpenStreetMap.", bad: false });
    } catch (e) {
      setGeo({ busy: false, text: `Not saved: ${msg(e)}`, bad: true });
    }
  };
  const save = async () => {
    setExp({ busy: true, text: null, bad: false });
    try {
      const { blob, name } = await fetchExport();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExp({ busy: false, text: `Saved ${name} (${bytesOf(blob.size)}): your profile, CV, board, drafts, rehearsals and settings.`, bad: false });
    } catch (e) {
      setExp({ busy: false, text: `The export did not work: ${msg(e)}`, bad: true });
    }
  };
  return (
    <Section
      id="p-data"
      title="Privacy and data"
      lead={
        info ? (
          info.path ? (
            <>
              Everything lives in one file: <code>{info.path}</code> · {bytesOf(info.bytes)}. Nothing is ever sent to an employer.
            </>
          ) : (
            <>This server keeps its data in memory, not in a file. Nothing is ever sent to an employer.</>
          )
        ) : failed ? (
          <>Where the data file is could not be read: {failed}. Nothing is ever sent to an employer.</>
        ) : (
          <>Everything lives in one file on this machine. Nothing is ever sent to an employer.</>
        )
      }
    >
      <ul className="pf-goes">
        {GOES.map(([goes, text]) => (
          <li key={text} className={goes ? undefined : "no"}>
            <span aria-hidden="true">{goes ? "→" : "×"}</span>
            <span className="sr">{goes ? "goes: " : "never goes: "}</span>
            {text}
          </li>
        ))}
      </ul>
      <Row label="Employer names">
        <div className="pf-seg" role="group" aria-label="Employer names in the CV lines golem gets">
          <button type="button" aria-pressed={!draft.sendEmployers} className={!draft.sendEmployers ? "on" : undefined} onClick={() => set({ sendEmployers: false })}>
            removed
          </button>
          <button type="button" aria-pressed={draft.sendEmployers} className={draft.sendEmployers ? "on" : undefined} onClick={() => set({ sendEmployers: true })}>
            kept
          </button>
        </div>
        <p className="pf-hint">
          Your experience lines go to golem to judge a posting, with the years and technologies but not your name, contacts, home town or salary floor. Employer names are left out unless you keep them here.
        </p>
      </Row>
      <Row label="Map tiles">
        <p className="pf-line">{tiles === null ? "Reading which tiles this server uses…" : tiles === "failed" ? "Could not read which tiles this server uses. Nothing is sent to an employer." : mapTilesText(tiles)}</p>
      </Row>
      <Row label="Address lookup">
        <div className="pf-seg" role="group" aria-label="Address lookup">
          <button type="button" aria-pressed={info?.geocoder !== "off"} className={info?.geocoder !== "off" ? "on" : undefined} onClick={() => void choose("nominatim")}>
            OpenStreetMap
          </button>
          <button type="button" aria-pressed={info?.geocoder === "off"} className={info?.geocoder === "off" ? "on" : undefined} onClick={() => void choose("off")}>
            off
          </button>
        </div>
        <p className="pf-hint">
          When on, an office or posting address is sent to nominatim.openstreetmap.org to find it on the map, one request a second, and nothing else: never your home, your name or your profile.
        </p>
        {geo.text ? (
          <p className={geo.bad ? "pf-warn" : "pf-hint ok"} role="status">
            {geo.text}
          </p>
        ) : null}
      </Row>
      <div className="pf-acts">
        <button type="button" className="pf-btn" aria-busy={exp.busy} onClick={() => void save()}>
          {exp.busy ? "Preparing the file…" : "Export everything"}
        </button>
        <button type="button" className="pf-btn danger" onClick={() => setAsking(true)}>
          Delete everything
        </button>
      </div>
      {exp.text ? (
        <p className={exp.bad ? "pf-warn" : "pf-hint ok"} role="status">
          {exp.text}
        </p>
      ) : null}
      <p className="pf-version">
        newMonday v{info?.version ?? "…"} · run by golem · {live ? `${stats.feeds} feed${stats.feeds === 1 ? "" : "s"}` : "feeds not counted yet"} · data on this machine
      </p>
      {asking ? <DeleteDialog info={info} onClose={() => setAsking(false)} onDone={onDeleted} /> : null}
    </Section>
  );
}

// ---- the page --------------------------------------------------------------------------------------------------------

type Toast = { ok: boolean; text: string };

/** The Profile page: one calm column with a side index. Edits stay on the page until "Save profile". */
export function ProfileScreen({ onChange, stats, live }: { onChange: () => void; stats: Stats; live: boolean }) {
  const [view, setView] = useState<ProfileFull | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cv, setCv] = useState<ProfileFull["cv"]>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [impact, setImpact] = useState<{ data: Impact | null; failed: string | null }>({ data: null, failed: null });
  const [cities, setCities] = useState<City[] | null>(null);
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  const load = useCallback(() => {
    fetchProfileFull().then(
      (v) => {
        setView(v);
        setCv(v.cv);
        setDraft((d) => d ?? draftOf(v));
      },
      (e: unknown) => setFailed(e instanceof ApiError ? e.message : msg(e)),
    );
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    let alive = true;
    fetchCities().then(
      (c) => alive && setCities(c),
      () => alive && setCities([]),
    );
    return () => {
      alive = false;
    };
  }, []);
  const saved = useMemo(() => (view ? draftOf(view) : null), [view]);
  const keys = draft && saved ? changesOf(draft, saved) : [];
  const dirty = keys.length > 0;
  const guard = useLeaveGuard(dirty);

  // The effect of the roles, scope, radius and home as they stand on the page, counted by the server without saving.
  const rolesKey = JSON.stringify(draft?.profile.roles ?? null);
  const scope = draft?.scope;
  const radius = draft?.radius;
  const home = draft?.home;
  useEffect(() => {
    if (!draft || scope === undefined || radius === undefined || home === undefined) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetchImpact({ roles: JSON.parse(rolesKey) as string[], scope, radiusKm: radius, home }, ctl.signal).then(
        (data) => setImpact({ data, failed: null }),
        (e: unknown) => !ctl.signal.aborted && setImpact((i) => ({ data: i.data, failed: msg(e) })),
      );
    }, 220);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // `draft` itself is not a dependency: only what the count depends on is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rolesKey, scope, radius, home, draft === null]);

  // The index follows the section in view.
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!view || typeof IntersectionObserver === "undefined") return;
    const root = page.current?.closest("main");
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = SECTIONS.find((s) => seen.get(s.id));
        if (first) setActive(first.id);
      },
      { root: root ?? null, rootMargin: "-8% 0px -62% 0px" },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [view]);
  const go = (id: string) => {
    setActive(id);
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(id)?.scrollIntoView?.({ block: "start", behavior: reduce ? "auto" : "smooth" });
  };

  const shout = useCallback((t: Toast) => setToast(t), []);
  useEffect(() => {
    if (!toast?.ok) return;
    const t = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(t);
  }, [toast]);

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const save = useCallback(async () => {
    if (!view || !draft || !saved || saving) return;
    const changed = changesOf(draft, saved);
    if (!changed.length) return;
    const edit: ProfileEdit = {};
    if (changed.some((k) => (PROFILE_KEYS as readonly string[]).includes(k))) edit.profile = draft.profile;
    if (changed.includes("home")) edit.home = draft.home.trim();
    if (changed.includes("scope")) edit.scope = draft.scope;
    if (changed.includes("radius")) edit.radiusKm = draft.radius;
    if (changed.includes("experience") || changed.includes("skills")) edit.experience = draft.experience;
    if (changed.includes("employers")) edit.sendEmployers = draft.sendEmployers;
    if (changed.includes("budget")) edit.nightBudget = draft.budget;
    if (changed.includes("hour")) edit.nightHour = draft.hour;
    if (changed.includes("searches")) edit.mcpSearches = draft.searches;
    if (changed.includes("day")) edit.workingDay = { start: draft.day.start, end: draft.day.end, timeZone: draft.day.zone };
    setSaving(true);
    try {
      const v = await saveProfileFull(edit);
      setView(v);
      setCv(v.cv);
      setDraft(draftOf(v));
      onChange();
      const bumped = v.version.n > view.version.n;
      shout({
        ok: true,
        text: [bumped ? `Saved as version ${v.version.n}.` : "Saved.", v.reclassified ? "Every posting is sorted again." : "", bumped && v.version.old > 0 ? `${fmt(v.version.old)} score${v.version.old === 1 ? " is" : "s are"} now “old”${v.night.budget > 0 ? " and candidates tonight" : ", and scoring is off"}.` : ""].filter(Boolean).join(" "),
      });
    } catch (e) {
      shout({ ok: false, text: `Not saved: ${msg(e)}. Your changes are still here.` });
    } finally {
      setSaving(false);
    }
  }, [view, draft, saved, saving, onChange, shout]);
  const discard = () => {
    if (view) setDraft(draftOf(view));
    shout({ ok: true, text: "Changes discarded." });
  };
  // Ctrl or Cmd + S saves.
  useEffect(() => {
    if (!dirty) return;
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [dirty, save]);

  const deleted = () => {
    setDraft(null);
    setView(null);
    onChange();
    window.location.hash = "#start";
  };

  if (!view || !draft || !saved) {
    return failed ? (
      <div className="pf-state" role="alert">
        <p>{failed === "the newMonday server did not answer" ? "The server did not answer. Start it with `just run`." : `The profile could not be read: ${failed}`}</p>
        <button type="button" className="pf-btn" onClick={() => {
            setFailed(null);
            load();
          }}>
          Try again
        </button>
      </div>
    ) : (
      <p className="pf-state" role="status">
        Reading your profile…
      </p>
    );
  }
  const savedOn = shortDate(view.version.savedAt);
  const country = countryOf(draft.home);
  return (
    <div className="pf" ref={page}>
      <p className="sub pf-sub">
        Everything golem uses to judge a role. {view.version.n > 0 ? <><b>Version {view.version.n}</b>{savedOn ? `, saved ${savedOn}` : ""}.</> : <b>Not saved yet.</b>} Saving a change sorts every posting again and marks older scores “old”.
        {view.version.old > 0 ? ` Right now ${fmt(view.version.old)} score${view.version.old === 1 ? " is" : "s are"} old.` : ""}
      </p>
      {!view.onboarded ? (
        <p className="pf-first">
          Nothing here yet. <a href="#start">Start with your CV</a>, or fill this in by hand; the rest of newMonday follows either way.
        </p>
      ) : null}
      <div className="pf-grid">
        <nav className="pf-toc" aria-label="On this page">
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" className={active === s.id ? "on" : undefined} aria-current={active === s.id ? "true" : undefined} onClick={() => go(s.id)}>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="pf-col">
          <AboutYou view={view} draft={draft} set={set} impact={impact.data} country={country} />
          <Where view={view} draft={draft} set={set} impact={impact.data} impactFailed={impact.failed} cities={cities} />
          <WorkingDay view={view} draft={draft} set={set} />
          <Cv view={view} draft={draft} cv={cv} refresh={load} onExperience={(experience) => set({ experience })} onUse={(profile, experience) => {
              // What golem read never touches what the person said they want next.
              const one = unified({ ...profile, next: draft.profile.next, levels: draft.profile.levels, belowLevel: draft.profile.belowLevel }, experience && (experience.entries.length || experience.skills.length) ? experience : draft.experience);
              set({ profile: one.profile, experience: one.experience });
              shout({ ok: true, text: "Added to the fields above. Press “Save profile” to keep them." });
            }} />
          <Night draft={draft} set={set} />
          <Data stats={stats} live={live} onDeleted={deleted} draft={draft} set={set} />
        </div>
      </div>
      {dirty ? (
        <div className="pf-bar" role="region" aria-label="Unsaved changes">
          <span className="n">
            {keys.length} unsaved change{keys.length === 1 ? "" : "s"}
          </span>
          <small>{savingDoes(keys)}</small>
          <button type="button" className="pf-btn quiet" onClick={discard} disabled={false}>
            Discard
          </button>
          <button type="button" className="pf-btn primary" aria-busy={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save profile"}
          </button>
        </div>
      ) : null}
      {toast ? (
        <div className={toast.ok ? "pf-toast" : "pf-toast bad"} role={toast.ok ? "status" : "alert"}>
          <span>{toast.text}</span>
          {toast.ok ? null : (
            <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>
              ×
            </button>
          )}
        </div>
      ) : null}
      {guard.pending !== null ? (
        <Modal title="Leave without saving?" onClose={guard.stay}>
          <p>
            You have {keys.length} unsaved change{keys.length === 1 ? "" : "s"} on this page. They are lost if you leave.
          </p>
          <div className="pf-dlg-acts">
            <button type="button" className="pf-btn primary" data-autofocus onClick={guard.stay}>
              Stay and keep editing
            </button>
            <button type="button" className="pf-btn" onClick={guard.leave}>
              Leave and discard
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
