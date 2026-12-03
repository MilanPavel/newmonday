import { useEffect, useState } from "react";
import { EMPTY_CV, EMPTY_PROFILE, saveProfile, type CvEvidence, type Profile, type ProfileView, type Scope } from "./api.ts";
import { CvInput, PlaceSearch, ProfileFields, ScopePick } from "./fields.tsx";
import { fetchLimits, fetchRunBrief, saveAndStart, type Limits } from "./first-api.ts";
import { RunSteps, useIntake } from "./intake.tsx";

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** The last step: what the first search does and what it uses, from the real limits; two buttons, one of which starts it. */
function ReadyStep({ budget, hour, saving, problem, onStart, onOnly, onBack }: { budget: number | null; hour: number | null; saving: boolean; problem: string | null; onStart: () => void; onOnly: () => void; onBack: () => void }) {
  const [limits, setLimits] = useState<Limits | null>(null);
  const [model, setModel] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchLimits().then((l) => alive && setLimits(l), () => undefined);
    fetchRunBrief().then((r) => alive && setModel(r.model), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const n = limits?.budget ?? budget;
  const offices = limits?.offices ?? null;
  return (
    <div className="card first">
      <h2 className="big">Ready to look for your first jobs</h2>
      <p className="muted">
        newMonday now reads the job feeds and the job sites, keeps what is near you and your kind of role, and has golem {n === null ? "score the best of them" : n > 0 ? `score the best ${plural(n, "posting")}` : "score nothing (the limit is 0)"} against your profile. It takes a few minutes. You can watch it and stop it at any step.
      </p>
      <p className="cost">
        <b>What this uses:</b> {n === null ? "model calls: one for each posting scored, plus one for the brief" : `about ${plural(n > 0 ? n + 1 : 0, "model call")}`}
        {model ? ` on ${model}` : ""}
        {offices === null ? "" : offices > 0 ? ` · up to ${plural(offices, "company page")} read for office addresses` : " · no company pages read for office addresses"} · no data leaves this machine except to golem and the job sites.
      </p>
      <div className="row">
        <button className="btn" type="button" disabled={saving} onClick={onStart}>
          Save my profile and start the first search
        </button>
        <button className="btn quiet" type="button" disabled={saving} onClick={onOnly}>
          Save only, I will start it later
        </button>
        <button className="lnk" type="button" disabled={saving} onClick={onBack}>
          Back to the profile
        </button>
      </div>
      <p className="muted sm">After this, a search runs each night at {String(hour ?? 2).padStart(2, "0")}:00. Change the hour and the limits in Sources, Run.</p>
      {problem ? (
        <p className="steps bad" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The first run: where you live, what kind of role, your CV. golem reads the CV and the profile it
 * returns is reviewed here; nothing is saved as the profile until the person says it looks right.
 * With no golem the same screen takes the profile by hand.
 */
export function StartScreen({ view, onSaved, onLast }: { view: ProfileView | null; onSaved: () => void; onLast?: (last: boolean) => void }) {
  const intake = useIntake();
  const [place, setPlace] = useState(view?.home.place ?? "");
  const [scope, setScope] = useState<Scope>(view?.home.scope ?? "near");
  const [wishes, setWishes] = useState(view?.wishes ?? "");
  const [cv, setCv] = useState("");
  const [cvName, setCvName] = useState("");
  const [review, setReview] = useState<Profile | null>(null);
  const [rows, setRows] = useState<CvEvidence | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    onLast?.(ready);
    return () => onLast?.(false);
  }, [ready, onLast]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { state } = intake;
  const running = state.phase === "running";

  const read = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    setReview(null);
    setRows(null);
    if (!cv.trim() && !view?.cv) {
      setProblem("Paste your CV first, or fill the profile in by hand.");
      return;
    }
    try {
      await saveProfile({ home: place, scope });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      return;
    }
    void intake.run({ ...(cv.trim() ? { cv, cvName } : {}), wishes });
  };

  const shown = review ?? (state.phase === "done" ? state.profile : null);
  const proposed = state.phase === "done" ? state.homePlace : "";
  // The skill rows the person is correcting: golem's, or none when the profile is typed by hand.
  const experience = rows ?? (state.phase === "done" ? state.experience : EMPTY_CV);
  /** Save the profile; `start` also starts the first search. A search that did not start says why and the profile is still saved. */
  const confirm = async (start: boolean) => {
    if (!shown) return;
    setSaving(true);
    setProblem(null);
    try {
      const first = await saveAndStart({ home: place || proposed, scope, profile: shown, ...(experience.entries.length || experience.skills.length ? { experience } : {}) }, start);
      onSaved();
      if (start && first && !first.started) {
        setProblem(`Your profile is saved. The first search did not start: ${first.why || "the server did not say why"}. You can start it from Admin, Runs and log.`);
        setSaving(false);
        return;
      }
      window.location.hash = start ? "#admin/run" : "#today";
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
    setSaving(false);
  };

  if (ready && shown) {
    return <ReadyStep budget={view?.night.budget ?? null} hour={view?.night.hour ?? null} saving={saving} problem={problem} onStart={() => void confirm(true)} onOnly={() => void confirm(false)} onBack={() => (setReady(false), setProblem(null))} />;
  }

  return (
    <>
      <p className="sub">No fields to fill beyond three. newMonday has golem read your CV, you correct what it got wrong, and the night shift has something to work from.</p>
      <form className="card startform" onSubmit={(e) => void read(e)}>
        <h2 className="ptitle">1 · Three questions</h2>
        <PlaceSearch value={place} onChange={setPlace} />
        <ScopePick value={scope} onChange={setScope} />
        <div className="field">
          <label htmlFor="start-wishes">What kind of role do you want?</label>
          <input id="start-wishes" className="inp" placeholder="data engineer, remote, a small team" value={wishes} onChange={(e) => setWishes(e.target.value)} disabled={running} />
        </div>
        <CvInput text={cv} name={cvName} onChange={(t, n) => (setCv(t), setCvName(n))} disabled={running} />
        {view?.cv && !cv.trim() ? <p className="cmt">// a CV is already stored ({view.cv.chars.toLocaleString("en")} characters). leave this empty to read it again.</p> : null}
        <div className="row">
          <button className="btn" type="submit" disabled={running}>
            {running ? "Reading…" : "Read my CV"}
          </button>
          {running ? (
            <button className="lnk" type="button" onClick={intake.stop}>
              Stop
            </button>
          ) : null}
          <button
            className="lnk"
            type="button"
            disabled={running}
            onClick={() => {
              setReview(review ?? view?.profile ?? EMPTY_PROFILE);
              intake.reset();
            }}
          >
            Fill it in by hand
          </button>
        </div>
        {problem ? (
          <p className="steps bad" role="alert">
            {problem}
          </p>
        ) : null}
      </form>

      {state.phase !== "idle" ? (
        <div className="card">
          <h2 className="ptitle">2 · golem reads it</h2>
          <RunSteps steps={state.steps} running={running} />
          {state.phase === "failed" ? (
            <div role="alert">
              <p className="steps bad">
                {state.golemDown ? "golem is not reachable. " : "The run failed. "}
                {state.message}
              </p>
              <p className="muted">Your form is kept. Try again, or fill the profile in by hand; the rest of newMonday works without golem.</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {shown ? (
        <div className="card">
          <h2 className="ptitle">{state.phase === "done" ? "3 · Does this look like you?" : "3 · Your profile, by hand"}</h2>
          {state.phase === "done" && proposed && !place ? (
            <p className="muted">
              golem read <b>{proposed}</b> from your CV.{" "}
              <button className="lnk" type="button" onClick={() => setPlace(proposed)}>
                Use it as home
              </button>
            </p>
          ) : null}
          <ProfileFields profile={shown} experience={experience} onChange={(p, e) => (setReview(p), setRows(e))} />
          <p className="cmt">// nothing is saved as your profile until the last step.</p>
          <button className="btn" type="button" onClick={() => setReady(true)}>
            Looks right, go on
          </button>
        </div>
      ) : null}
    </>
  );
}
