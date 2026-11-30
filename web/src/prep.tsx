import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { editApplication, fetchBoard, type InterviewEdit } from "./api.ts";
import { DrillPanel } from "./drill.tsx";
import "./prep.css";
import { InterviewForm } from "./prep-interview.tsx";
import { buildPack, fetchPrepList, fetchStories, type PackSummary, type PrepList, type Settings } from "./prep-api.ts";
import { PackScreen } from "./prep-pack.tsx";
import { StoryBank } from "./prep-stories.tsx";
import { dayMonth, inDays, shortDay } from "./prep-words.ts";
import type { PrepRoute } from "./routes.ts";
import { message } from "./words.ts";

type Upcoming = PrepList["upcoming"][number];
type Undated = PrepList["undated"][number];

/** A pack's state in the list: a bar of how ready it is, or what it is waiting for. */
function Progress({ pack }: { pack: PackSummary | null }) {
  if (pack === null) return <span className="pr-rstate">no pack yet</span>;
  if (pack.status === "building") return <span className="pr-rstate now">building…</span>;
  if (pack.status === "waiting") return <span className="pr-rstate">waiting for golem</span>;
  if (pack.status === "failed") return <span className="pr-rstate bad">build failed</span>;
  if (pack.status === "canceled") return <span className="pr-rstate">stopped</span>;
  return (
    <span className="pr-rd" role="img" aria-label={`${pack.percent}% ready${pack.missing ? ", a part is missing" : ""}`}>
      <i style={{ width: `${Math.max(pack.percent, 3)}%` }} />
    </span>
  );
}

const roundWords = (i: Upcoming["interview"]): string => {
  const round = i.round ? `round ${i.round}${i.rounds ? ` of ${i.rounds}` : ""}` : "";
  return [round, i.kind.trim()].filter(Boolean).join(", ");
};

function Item({ href, on, children }: { href: string; on: boolean; children: ReactNode }) {
  return (
    <a className={`pr-pi${on ? " on" : ""}`} href={href} aria-current={on ? "page" : undefined}>
      {children}
    </a>
  );
}

/** An application with no interview date: "set a date" opens the date right in the list. */
function UndatedItem({ u, on, onSet }: { u: Undated; on: boolean; onSet: (id: number, edit: InterviewEdit) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <li>
      <Item href={`#prep/a/${u.application}`} on={on}>
        <span className="pr-nm">{u.title}</span>
        <span className="pr-co">
          {u.company} · {u.stage === "interview" ? "in interviews" : "applied"} {u.since ? dayMonth(u.since.slice(0, 10)) : ""}
        </span>
      </Item>
      {open ? (
        <div className="pr-setdate">
          <InterviewForm id={`sd${u.application}`} dateOnly value={null} onSave={(e) => onSet(u.application, e)} onCancel={() => (setOpen(false), toggle.current?.focus())} />
        </div>
      ) : (
        <button ref={toggle} type="button" className="pr-lnk pr-setbtn" aria-expanded={false} onClick={() => setOpen(true)}>
          set a date{" "}<span className="sr">for {u.title} at {u.company}</span>
        </button>
      )}
    </li>
  );
}

function ListColumn({ list, route, onSet }: { list: PrepList | null; route: PrepRoute | { kind: "none" }; onSet: (id: number, edit: InterviewEdit) => Promise<void> }) {
  if (!list) return <aside className="pr-list" aria-label="Interviews" aria-busy="true" />;
  const card = route.kind === "card" ? route.application : null;
  return (
    <aside className="pr-list" aria-label="Interviews">
      <h2>Coming up</h2>
      {list.upcoming.length ? (
        <ul className="pr-ul">
          {list.upcoming.map((u) => (
            <li key={u.application}>
              <Item href={`#prep/a/${u.application}`} on={card === u.application}>
                <span className="pr-when">
                  <b>{shortDay(u.interview.date ?? "")}</b>
                  {u.interview.time ? ` ${u.interview.time}` : ""} · {inDays(u.daysTo)}
                </span>
                <span className="pr-nm">{u.title}</span>
                <span className="pr-co">
                  {u.company}
                  {roundWords(u.interview) ? ` · ${roundWords(u.interview)}` : ""}
                </span>
                <Progress pack={u.pack} />
              </Item>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pr-lnone">
          Nothing booked. Give a card on your <a href="#pipeline">pipeline</a> an interview date, and golem builds its pack.
        </p>
      )}
      <h2>Applied, no date yet</h2>
      {list.undated.length ? (
        <ul className="pr-ul dim">
          {list.undated.map((u) => (
            <UndatedItem key={u.application} u={u} on={card === u.application} onSet={onSet} />
          ))}
        </ul>
      ) : (
        <p className="pr-lnone">Every applied card has a date, or nothing is applied yet.</p>
      )}
      <h2>Without a posting</h2>
      <ul className="pr-ul dim">
        <li>
          <Item href="#prep/usual" on={route.kind === "usual"}>
            <span className="pr-nm">The usual questions</span>
            <span className="pr-co">pitch, failure, conflict, why leave</span>
            {list.usual ? <Progress pack={list.usual} /> : null}
          </Item>
        </li>
        <li>
          <Item href="#prep/stories" on={route.kind === "stories"}>
            <span className="pr-nm">Your stories · {list.stories}</span>
            <span className="pr-co">from your CV, used by every pack</span>
          </Item>
        </li>
      </ul>
    </aside>
  );
}

/** A pack that was never made: say so and offer it. Asking never needs golem to be there. */
function NoPack({ what, onBuild, hint }: { what: string; onBuild: () => Promise<void>; hint: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="pr-state waiting">
      <p className="pr-st-h">{what} has no pack yet</p>
      <p>{hint}</p>
      <button type="button" className="pr-btn p" onClick={() => onBuild().catch((e: unknown) => setError(message(e)))}>
        Build it now
      </button>
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Empty() {
  return (
    <div className="pr-empty big">
      <p className="pr-empty-h">No interviews to prepare for yet</p>
      <p>
        When a card on your pipeline gets an interview date, golem builds its prep pack here: what the company does, how they interview, the questions to expect and your stories for each. You do not have to wait: the usual questions and your story bank are ready now.
      </p>
      <div className="pr-row">
        <a className="pr-btn p" href="#pipeline">
          Open the pipeline
        </a>
        <a className="pr-btn g" href="#prep/usual">
          The usual questions
        </a>
        <a className="pr-btn g" href="#prep/stories">
          Your stories
        </a>
      </div>
    </div>
  );
}

/** The interview prep page: the list at the left, one pack at the right. At phone width the list is a screen and a pack opens as its own. */
export function InterviewPrep({ route, onChange }: { route: PrepRoute; onChange: () => void }) {
  const [list, setList] = useState<PrepList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [bank, setBank] = useState<{ id: number; title: string }[] | null>(null);
  const [tick, setTick] = useState(0);
  // Bumped when a rehearsal changes the pack (an answer counts as a practice), so the pack on screen reads itself again.
  const [stamp, setStamp] = useState(0);
  const main = useRef<HTMLDivElement>(null);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    fetchPrepList().then(
      (l) => {
        if (!alive) return;
        setList(l);
        setSettings(l.settings);
        setError(null);
      },
      (err: unknown) => alive && setError(message(err)),
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  // The story bank for the pickers; asked again when the list is.
  useEffect(() => {
    let alive = true;
    fetchStories().then(
      (v) => alive && setBank(v.stories.map((s) => ({ id: s.id, title: s.title }))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [tick]);
  // A pack that is being built moves its bar: look at the list again while one builds.
  const busy = list ? list.upcoming.some((u) => u.pack?.status === "building") || list.usual?.status === "building" : false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [busy, reload]);

  // A card that is not in the list (its interview is past): find its pack on the board.
  const card = route.kind === "card" ? route.application : null;
  const inList = list && card !== null ? list.upcoming.some((u) => u.application === card) || list.undated.some((u) => u.application === card) : true;
  const [old, setOld] = useState<{ application: number; pack: number | null; title: string } | null>(null);
  useEffect(() => {
    if (card === null || inList) return;
    let alive = true;
    fetchBoard().then(
      (b) => {
        const a = b.applications.find((x) => x.id === card);
        if (alive) setOld(a ? { application: a.id, pack: a.pack?.id ?? null, title: `${a.company}, ${a.title}` } : null);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [card, inList, tick]);

  // The old rehearsal's addresses: `#prep/12` (by posting) goes to the drill of that card, `#prep/rehearse` to the usual questions' drill.
  const legacy = route.kind === "legacy" ? route.posting : undefined;
  useEffect(() => {
    if (route.kind !== "legacy") return;
    if (legacy === null) {
      window.location.replace("#prep/usual/drill/new");
      return;
    }
    if (!list) return;
    const known = [...list.upcoming, ...list.undated].find((c) => c.posting === legacy);
    if (known) {
      window.location.replace(`#prep/a/${known.application}/drill/new`);
      return;
    }
    let alive = true;
    fetchBoard().then(
      (b) => {
        const a = b.applications.find((x) => x.posting === legacy);
        if (alive) window.location.replace(a ? `#prep/a/${a.id}/drill/new` : "#prep");
      },
      () => alive && window.location.replace("#prep"),
    );
    return () => {
      alive = false;
    };
  }, [route.kind, legacy, list]);

  const explicit = route.kind === "card" || route.kind === "usual" || route.kind === "stories";
  const first = list?.upcoming[0]?.application ?? null;
  const shown: PrepRoute | { kind: "none" } = explicit ? route : first !== null ? { kind: "card", application: first } : { kind: "none" };
  const key = shown.kind === "card" ? `a${shown.application}` : shown.kind;
  useEffect(() => {
    main.current?.scrollTo?.(0, 0);
    document.querySelector(".main")?.scrollTo?.(0, 0);
  }, [key]);

  const setDate = async (id: number, edit: InterviewEdit) => {
    await editApplication(id, edit);
    reload();
    onChange();
    window.location.hash = `#prep/a/${id}`;
  };
  const changed = useCallback(() => {
    reload();
    onChange();
  }, [reload, onChange]);
  const rehearsed = useCallback(() => {
    setStamp((n) => n + 1);
    reload();
    onChange();
  }, [reload, onChange]);

  let body: ReactNode;
  let packId: number | null = null;
  if (error && !list) {
    body = (
      <div className="pr-state failed" role="alert">
        <p className="pr-st-h">The interview prep did not load</p>
        <p>{error}</p>
        <button type="button" className="pr-btn p" onClick={reload}>
          Try again
        </button>
      </div>
    );
  } else if (!list) {
    body = (
      <p className="pr-load" role="status">
        Loading your interviews…
      </p>
    );
  } else if (shown.kind === "stories") {
    body = <StoryBank onChanged={changed} />;
  } else if (shown.kind === "usual") {
    packId = list.usual?.id ?? null;
    body = list.usual ? (
      <PackScreen key="usual" id={list.usual.id} stamp={stamp} settings={settings} onSettings={setSettings} golem={list.golem} bank={bank} onChanged={changed} />
    ) : (
      <NoPack
        what="The usual questions"
        hint="Twenty minutes of the questions every interview asks: your pitch, a failure, a conflict, why you are leaving. golem writes them from your profile and your stories."
        onBuild={async () => {
          await buildPack({ usual: true });
          reload();
        }}
      />
    );
  } else if (shown.kind === "card") {
    const up = list.upcoming.find((u) => u.application === shown.application);
    const un = list.undated.find((u) => u.application === shown.application);
    packId = up?.pack?.id ?? (old && old.application === shown.application ? old.pack : null);
    if (up?.pack) body = <PackScreen key={`p${up.pack.id}`} id={up.pack.id} stamp={stamp} settings={settings} onSettings={setSettings} golem={list.golem} bank={bank} onChanged={changed} />;
    else if (up)
      body = (
        <NoPack
          what={`${up.company}, ${up.title}`}
          hint="The interview has a date, but golem has not made its pack. Build it now, or golem builds it before the day."
          onBuild={async () => {
            await buildPack({ application: up.application });
            reload();
          }}
        />
      );
    else if (un)
      body = (
        <div className="pr-undated">
          <div className="pr-hd">
            <div>
              <div className="pr-date">No interview date yet</div>
              <h2 id="pk-title" className="pr-title" tabIndex={-1}>
                {un.company}, {un.title}
              </h2>
              <div className="pr-subline">Set the date when you have it, and golem builds the prep pack at once.</div>
            </div>
          </div>
          <div className="pr-card">
            <div className="pr-ch">
              <h3>The interview</h3>
            </div>
            <InterviewForm id={`u${un.application}`} value={null} onSave={(e) => setDate(un.application, e)} />
          </div>
        </div>
      );
    else if (old && old.application === shown.application && old.pack !== null) body = <PackScreen key={`p${old.pack}`} id={old.pack} stamp={stamp} settings={settings} onSettings={setSettings} golem={list.golem} bank={bank} onChanged={changed} />;
    else if (old && old.application === shown.application)
      body = (
        <NoPack
          what={old.title}
          hint="This card has no pack. Its interview is past, or it has no date."
          onBuild={async () => {
            await buildPack({ application: old.application });
            reload();
          }}
        />
      );
    else
      body = (
        <p className="pr-load" role="status">
          Looking for that card…
        </p>
      );
  } else if (list.upcoming.length === 0 && list.undated.length === 0) {
    body = <Empty />;
  } else {
    body = <Empty />;
  }

  return (
    <div className="pr-wrap" data-open={explicit ? "pack" : "list"}>
      <h1 className="sr">Interview prep</h1>
      <ListColumn list={list} route={shown} onSet={setDate} />
      <div className="pr-main" ref={main}>
        <a className="pr-back" href="#prep">
          ← Interview prep
        </a>
        {error && list ? (
          <p className="pr-err" role="alert">
            {error}
          </p>
        ) : null}
        {body}
      </div>
      {list && (shown.kind === "card" || shown.kind === "usual") && shown.drill ? <DrillPanel key={packId ?? "none"} target={shown.kind === "card" ? { kind: "card", application: shown.application } : { kind: "usual" }} packId={packId} ask={shown.drill} golem={list.golem} onChanged={rehearsed} /> : null}
    </div>
  );
}
