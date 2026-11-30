import { useEffect, useState } from "react";
import { fetchProfile, saveProfile, type Profile, type ProfileView, type Scope, type Stats } from "./api.ts";
import { CvInput, PlaceSearch, ProfileFields, ScopePick } from "./fields.tsx";
import { RunSteps, useIntake } from "./intake.tsx";

type Note = { ok: boolean; text: string };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Home({ view, note, onSaved }: { view: ProfileView; note: Note | null; onSaved: (v: ProfileView | null, note: Note) => void }) {
  const [place, setPlace] = useState(view.home.place);
  const [scope, setScope] = useState<Scope>(view.home.scope);
  const [radius, setRadius] = useState(view.home.radiusKm);
  const [budget, setBudget] = useState(view.night.budget);
  const [hour, setHour] = useState(view.night.hour);
  const save = async () => {
    try {
      const v = await saveProfile({ home: place, scope, radiusKm: radius, nightBudget: budget, nightHour: hour });
      onSaved(v, { ok: true, text: v.reclassified ? "Saved. Every posting is sorted again for the new home." : "Saved." });
    } catch (e) {
      onSaved(null, { ok: false, text: msg(e) });
    }
  };
  return (
    <div className="card">
      <h2 className="ptitle">Where you are</h2>
      <PlaceSearch value={place} onChange={setPlace} label="Home place" />
      {place.trim() && view.home.place === place && !view.home.readable ? <p className="steps bad">newmonday does not know this place, so it measures from Prague until you pick a city from the list.</p> : null}
      <ScopePick value={scope} onChange={setScope} />
      <div className="field">
        <label htmlFor="radius">“Near” means within (km)</label>
        <input id="radius" className="inp short" type="number" min={1} max={300} value={radius} onChange={(e) => setRadius(Math.round(Number(e.target.value)) || 1)} />
      </div>
      <div className="field">
        <label htmlFor="night-budget">Postings golem scores a night</label>
        <input id="night-budget" className="inp short" type="number" min={0} max={60} value={budget} onChange={(e) => setBudget(Math.min(60, Math.max(0, Math.round(Number(e.target.value)) || 0)))} aria-describedby="night-budget-hint" />
        <p className="cmt" id="night-budget-hint">
          // 0 turns scoring off, 60 is the most. The feeds are read every night either way.
        </p>
      </div>
      <div className="field">
        <label htmlFor="night-hour">The night shift starts at</label>
        <select id="night-hour" className="inp short" value={hour} onChange={(e) => setHour(Number(e.target.value))}>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, "0")}:00
            </option>
          ))}
        </select>
      </div>
      <button className="btn" type="button" onClick={() => void save()}>
        Save home
      </button>
      {note ? (
        <p className={note.ok ? "cmt" : "steps bad"} role="status">
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

function About({ view, note, onSaved }: { view: ProfileView; note: Note | null; onSaved: (v: ProfileView | null, note: Note) => void }) {
  const [profile, setProfile] = useState<Profile>(view.profile);
  const save = async () => {
    try {
      const v = await saveProfile({ profile });
      onSaved(v, { ok: true, text: v.reclassified ? "Saved. The title filter follows your roles now." : "Saved." });
    } catch (e) {
      onSaved(null, { ok: false, text: msg(e) });
    }
  };
  return (
    <div className="card">
      <h2 className="ptitle">Your profile</h2>
      <ProfileFields profile={profile} onChange={setProfile} />
      <p className="cmt">// your roles feed the title pre-score on the Sources screen: a posting counts as your kind when its title holds every word of a role.</p>
      <button className="btn" type="button" onClick={() => void save()}>
        Save profile
      </button>
      {note ? (
        <p className={note.ok ? "cmt" : "steps bad"} role="status">
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

function Cv({ view, onSaved }: { view: ProfileView; onSaved: (v: ProfileView | null, note: Note) => void }) {
  const intake = useIntake();
  const [other, setOther] = useState(false);
  const [cv, setCv] = useState("");
  const [cvName, setCvName] = useState("");
  const [proposal, setProposal] = useState<Profile | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { state } = intake;
  const running = state.phase === "running";
  const shown = proposal ?? (state.phase === "done" ? state.profile : null);
  const again = () => {
    setProposal(null);
    setNote(null);
    void intake.run(other && cv.trim() ? { cv, cvName } : {});
  };
  const replace = async () => {
    if (!shown) return;
    try {
      onSaved(await saveProfile({ profile: shown }), { ok: true, text: "Replaced with what you reviewed." });
      setProposal(null);
      intake.reset();
    } catch (e) {
      setNote(msg(e));
    }
  };
  return (
    <div className="card">
      <h2 className="ptitle">Your CV</h2>
      <p className="muted">
        {view.cv ? (
          <>
            Stored on this machine{view.cv.name ? `: ${view.cv.name}` : ""}, <b>{view.cv.chars.toLocaleString("en")}</b> characters. golem sees it with contact details taken out.
          </>
        ) : (
          "No CV stored yet. Paste it below and golem reads it."
        )}
      </p>
      {other || !view.cv ? <CvInput text={cv} name={cvName} onChange={(t, n) => (setCv(t), setCvName(n))} disabled={running} /> : null}
      <div className="row">
        <button className="btn" type="button" disabled={running || (!view.cv && !cv.trim())} onClick={again}>
          {running ? "Reading…" : "Read my CV again"}
        </button>
        {view.cv ? (
          <button className="lnk" type="button" onClick={() => setOther(!other)}>
            {other ? "Use the stored CV" : "Use another CV"}
          </button>
        ) : null}
        {running ? (
          <button className="lnk" type="button" onClick={intake.stop}>
            Stop
          </button>
        ) : null}
      </div>
      {state.phase !== "idle" ? <RunSteps steps={state.steps} running={running} /> : null}
      {state.phase === "failed" ? (
        <p className="steps bad" role="alert">
          {state.golemDown ? "golem is not reachable. " : "The run failed. "}
          {state.message} Your profile is unchanged, and you can edit it by hand above.
        </p>
      ) : null}
      {shown ? (
        <div className="review">
          <h3 className="ptitle">What golem read, to review</h3>
          <ProfileFields profile={shown} onChange={setProposal} />
          <div className="row">
            <button className="btn" type="button" onClick={() => void replace()}>
              Replace my profile with this
            </button>
            <button
              className="lnk"
              type="button"
              onClick={() => {
                setProposal(null);
                intake.reset();
              }}
            >
              Keep mine
            </button>
          </div>
        </div>
      ) : null}
      {note ? (
        <p className="cmt" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** The Profile screen: home, wanted roles and the rest, all editable by hand; the CV can be read again. */
const SCOPE_WORDS: Record<string, string> = { near: "near me", country: "my country", europe: "Europe", anywhere: "anywhere" };

/** The night shift as it stands (it left the sidebar), and where the data lives (it left the footer). */
function Facts({ stats, live, view }: { stats: Stats; live: boolean; view: ProfileView }) {
  const hour = `${String(view.night.hour).padStart(2, "0")}:00`;
  return (
    <>
      <section className="card" aria-labelledby="night-h">
        <h2 className="ptitle" id="night-h">
          <span className="dot" aria-hidden="true" />
          Night shift
        </h2>
        <dl className="kv">
          <dt>sweep</dt>
          <dd>{hour}</dd>
          <dt>feeds</dt>
          <dd>{stats.feeds.toLocaleString("en")}</dd>
          <dt>scope</dt>
          <dd>{live ? (SCOPE_WORDS[stats.scope] ?? stats.scope) : "not set"}</dd>
        </dl>
        <p className="note">The hour and the budget are set under Where you are.</p>
      </section>
      <section className="card" aria-labelledby="data-h">
        <h2 className="ptitle" id="data-h">
          Privacy and data
        </h2>
        <dl className="kv">
          <dt>data</dt>
          <dd>{live ? "this machine" : "waiting for the server"}</dd>
          <dt>snapshot</dt>
          <dd>{stats.snapshot ? stats.snapshot.slice(0, 10) : "none"}</dd>
          <dt>version</dt>
          <dd>newmonday v0.1</dd>
        </dl>
      </section>
    </>
  );
}

export function ProfileScreen({ onChange, stats, live }: { onChange: () => void; stats: Stats; live: boolean }) {
  const [view, setView] = useState<ProfileView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchProfile().then(
      (v) => alive && setView(v),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, []);
  const [notes, setNotes] = useState<{ home: Note | null; about: Note | null }>({ home: null, about: null });
  const saved = (which: "home" | "about") => (v: ProfileView | null, note: Note) => {
    if (v) {
      setView(v);
      onChange();
    }
    setNotes({ home: which === "home" ? note : null, about: which === "about" ? note : null });
  };
  if (!view) return <p className="cmt">{failed ? "The server did not answer. Start it with `just run`." : "Reading…"}</p>;
  // A new key remounts a card on a saved result, so it shows what the server holds.
  return (
    <>
      {!view.onboarded ? (
        <p className="hidnote">
          Nothing here yet. <a href="#start">Start with your CV</a>, or fill this in by hand; the rest of newmonday follows either way.
        </p>
      ) : null}
      <div className="pgrid">
        <div className="col">
          <Home key={JSON.stringify([view.home, view.night])} view={view} note={notes.home} onSaved={saved("home")} />
          <Cv view={view} onSaved={saved("about")} />
          <Facts stats={stats} live={live} view={view} />
        </div>
        <About key={JSON.stringify(view.profile)} view={view} note={notes.about} onSaved={saved("about")} />
      </div>
    </>
  );
}
