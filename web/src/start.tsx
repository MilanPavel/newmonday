import { useState } from "react";
import { EMPTY_PROFILE, saveProfile, type Profile, type ProfileView, type Scope } from "./api.ts";
import { CvInput, PlaceSearch, ProfileFields, ScopePick } from "./fields.tsx";
import { RunSteps, useIntake } from "./intake.tsx";

/**
 * The first run: where you live, what kind of role, your CV. golem reads the CV and the profile it
 * returns is reviewed here; nothing is saved as the profile until the person says it looks right.
 * With no golem the same screen takes the profile by hand.
 */
export function StartScreen({ view, onSaved }: { view: ProfileView | null; onSaved: () => void }) {
  const intake = useIntake();
  const [place, setPlace] = useState(view?.home.place ?? "");
  const [scope, setScope] = useState<Scope>(view?.home.scope ?? "near");
  const [wishes, setWishes] = useState(view?.wishes ?? "");
  const [cv, setCv] = useState("");
  const [cvName, setCvName] = useState("");
  const [review, setReview] = useState<Profile | null>(null);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { state } = intake;
  const running = state.phase === "running";

  const read = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    setReview(null);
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
  const confirm = async () => {
    if (!shown) return;
    setSaving(true);
    setProblem(null);
    try {
      await saveProfile({ home: place || proposed, scope, profile: shown, ...(state.phase === "done" ? { experience: state.experience } : {}) });
      setSaved(true);
      onSaved();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
    setSaving(false);
  };

  if (saved) {
    return (
      <div className="card done">
        <h2 className="big">I'm on it.</h2>
        <p className="lede">Your profile is saved. The Sources screen now measures from your home, and the title filter looks for your roles.</p>
        <div className="row">
          <a className="btn" href="#sources">
            See what newMonday reads
          </a>
          <a className="lnk" href="#profile">
            Review the profile
          </a>
        </div>
      </div>
    );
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
          <ProfileFields profile={shown} onChange={setReview} />
          <p className="cmt">// nothing is saved as your profile until you press the button.</p>
          <button className="btn" type="button" disabled={saving} onClick={() => void confirm()}>
            {saving ? "Saving…" : "Looks right, save it"}
          </button>
        </div>
      ) : null}
    </>
  );
}
