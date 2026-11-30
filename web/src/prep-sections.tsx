import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { addQuestion, patchPack, practiseQuestion, removeQuestion, saveFloor, setQuestion, type Asked, type Pack, type Question, type Settings, type Source, type Why } from "./prep-api.ts";
import { dayMonth, isoDay, plural, WHY_WORDS } from "./prep-words.ts";
import { message } from "./words.ts";

/** What every section of a pack needs: the pack, a way to take a newer one, and a way to ask for the pack to be built again. */
export type SectionProps = {
  pack: Pack;
  take: (pack: Pack) => void;
  reload: () => void;
  build: (reuseResearch: boolean) => Promise<Asked | null>;
};

// ---- numbered sources ----------------------------------------------------------------------------------------------------

const SourcesCtx = createContext<{ show: (n: number) => void }>({ show: () => undefined });
export const SourcesProvider = SourcesCtx.Provider;

/** A small source number after a statement; pressing it opens the list of sources at that one. */
export function Sup({ of }: { of: number[] }) {
  const { show } = useContext(SourcesCtx);
  if (of.length === 0) return null;
  return (
    <sup>
      {of.map((n, i) => (
        <span key={n}>
          {i ? "," : ""}
          <button type="button" className="pr-supb" onClick={() => show(n)}>
            <span className="sr">source </span>
            {n}
          </button>
        </span>
      ))}
    </sup>
  );
}

const host = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function Sources({ sources, open, onOpen, mark }: { sources: Source[]; open: boolean; onOpen: (open: boolean) => void; mark: number | null }) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (mark === null || !open) return;
    const li = list.current?.querySelector<HTMLElement>(`[data-n="${mark}"]`);
    li?.scrollIntoView?.({ block: "nearest" });
  }, [mark, open]);
  if (sources.length === 0) return null;
  return (
    <details className="pr-srcs" open={open} onToggle={(e) => onOpen(e.currentTarget.open)}>
      <summary>{plural(sources.length, "source")}</summary>
      <ol ref={list}>
        {sources.map((s) => (
          <li key={s.n} value={s.n} data-n={s.n} className={s.n === mark ? "hit" : undefined}>
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.title || host(s.url)}
            </a>
            <span className="pr-sm">
              {host(s.url)}
              {s.date ? ` · ${s.date}` : ""}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

// ---- a card of the pack ------------------------------------------------------------------------------------------------

export function Card({ id, title, small, children, className = "", busy = false }: { id: string; title: string; small?: ReactNode; children: ReactNode; className?: string; busy?: boolean }) {
  return (
    <section className={`pr-card ${className}`.trim()} id={id} aria-labelledby={`${id}-h`} aria-busy={busy || undefined} tabIndex={-1}>
      <div className="pr-ch">
        <h3 id={`${id}-h`}>{title}</h3>
        {small ? <small>{small}</small> : null}
      </div>
      {children}
    </section>
  );
}

/** A part golem could not make, in the card it belongs to. The rest of the pack stays. */
export function Missing({ part, reason, onTry }: { part: string; reason: string; onTry: () => void }) {
  return (
    <div className="pr-miss" role="status">
      <p>
        <b>golem could not {part}.</b> {reason}
      </p>
      <button type="button" className="pr-lnk" onClick={onTry}>
        try again
      </button>
    </div>
  );
}

/** A card whose text is not here yet because golem is writing it. */
export function Writing({ what }: { what: string }) {
  return (
    <p className="pr-writing" aria-hidden="true">
      <span /> golem is writing {what}
    </p>
  );
}

// ---- what golem found ------------------------------------------------------------------------------------------------------

export function Found({ pack, build, building, srcOpen, setSrcOpen, mark }: SectionProps & { building: boolean; srcOpen: boolean; setSrcOpen: (o: boolean) => void; mark: number | null }) {
  const research = pack.missing.find((m) => m.part === "research");
  return (
    <Card
      id="pk-co"
      title="What golem found"
      busy={building}
      small={
        pack.builtAt && !research ? (
          <>
            researched {dayMonth(isoDay(pack.builtAt))} · {plural(pack.sources.length, "public page")} ·{" "}
            <button type="button" className="pr-lnk" onClick={() => void build(false)}>
              refresh{" "}<span className="sr">the research: runs the researcher again, the pack keeps what you wrote</span>
            </button>
          </>
        ) : null
      }
    >
      {research ? <Missing part="read about the company" reason={research.reason} onTry={() => void build(false)} /> : null}
      {pack.facts.length ? (
        <ul className="pr-facts">
          {pack.facts.map((f) => (
            <li key={f.text}>
              {f.text} <Sup of={f.sources} />
            </li>
          ))}
        </ul>
      ) : research || building ? null : <p className="pr-faint">golem found nothing public to say about them.</p>}
      {building && !pack.facts.length && !research ? <Writing what="what it found" /> : null}
      <Sources sources={pack.sources} open={srcOpen} onOpen={setSrcOpen} mark={mark} />
    </Card>
  );
}

// ---- how they interview ------------------------------------------------------------------------------------------------------

export function How({ pack, building }: { pack: Pack; building: boolean }) {
  const kind = pack.interview?.kind.trim().toLowerCase() ?? "";
  const now = kind ? pack.process.findIndex((s) => s.name.toLowerCase().includes(kind) || kind.includes(s.name.toLowerCase())) : -1;
  return (
    <Card id="pk-how" title="How they interview" small="their hiring page + your notes" busy={building}>
      {pack.process.length ? (
        <ol className="pr-steps">
          {pack.process.map((s, i) => (
            <li key={`${s.name}-${i}`} className={i === now ? "now" : undefined} aria-current={i === now ? "step" : undefined}>
              <b>{s.name}</b> {s.detail}
              <span className="pr-sm">
                {s.origin === "your notes" ? "your notes" : "their hiring page"} <Sup of={s.sources} />
              </span>
            </li>
          ))}
        </ol>
      ) : building ? (
        <Writing what="how they interview" />
      ) : (
        <p className="pr-faint">No steps found. Paste what you know into Your notes, and golem reads it.</p>
      )}
    </Card>
  );
}

// ---- likely questions ------------------------------------------------------------------------------------------------------

const FILTERS: { key: string; label: string; kinds: string[] }[] = [
  { key: "posting", label: "from the posting", kinds: ["posting"] },
  { key: "gap", label: "your gaps", kinds: ["gap"] },
  { key: "values", label: "their values", kinds: ["values"] },
  { key: "blog", label: "their blog", kinds: ["blog"] },
  { key: "notes", label: "from your notes", kinds: ["notes"] },
];
const SHOWN = 6;

const QUOTED = new Set(["posting", "values"]);

function WhyLine({ why }: { why: Why[] }) {
  if (why.length === 0) return null;
  return (
    <span className="pr-why">
      {why.map((w, i) => (
        <span key={i}>
          {i ? " · " : ""}
          {WHY_WORDS[w.kind] ?? w.kind}
          {w.text ? `: ${QUOTED.has(w.kind) ? `"${w.text}"` : w.text}` : ""} <Sup of={w.sources} />
        </span>
      ))}
    </span>
  );
}

const stateWords = (q: Question): { text: string; tone: "ok" | "half" | "no" } =>
  q.practised === 0 ? { text: "not yet", tone: "no" } : { text: `practised ${q.practised}× · ${q.state === "new" ? "thin" : q.state}`, tone: q.state === "strong" || q.state === "ok" ? "ok" : "half" };

export function Questions({ pack, take, building, onError }: SectionProps & { building: boolean; onError: (m: string | null) => void }) {
  const [filter, setFilter] = useState("all");
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [undo, setUndo] = useState<{ id: number; practised: number; state: Question["state"] } | null>(null);
  const [said, setSaid] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const kindsHere = new Set(pack.questions.flatMap((q) => q.why.map((w) => w.kind)));
  const chips = FILTERS.filter((f) => f.kinds.some((k) => kindsHere.has(k)));
  const active = FILTERS.find((f) => f.key === filter);
  const rows = active ? pack.questions.filter((q) => q.why.some((w) => active.kinds.includes(w.kind))) : pack.questions;
  const shown = all ? rows : rows.slice(0, SHOWN);
  const run = (job: Promise<Pack>, then?: () => void) =>
    job.then(
      (p) => {
        onError(null);
        take(p);
        then?.();
      },
      (err: unknown) => onError(message(err)),
    );
  const practise = (q: Question) => {
    setUndo({ id: q.id, practised: q.practised, state: q.state });
    setSaid(`Marked one practice of: ${q.text}`);
    void run(practiseQuestion(q.id));
  };
  const back = () => {
    if (!undo) return;
    const u = undo;
    setUndo(null);
    setSaid("Took the practice back.");
    void run(setQuestion(u.id, { practised: u.practised, state: u.state }));
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    void run(addQuestion(pack.id, t), () => {
      setDraft("");
      setAdding(false);
      setAll(true);
      setFilter("all");
      setSaid("Question added.");
      addBtn.current?.focus();
    });
  };
  const rest = rows.length - shown.length;
  return (
    <Card id="pk-q" title="Likely questions" small={pack.questions.length ? `${pack.questions.length} · ranked by how likely` : undefined} busy={building}>
      {chips.length ? (
        <div className="pr-qf" role="group" aria-label="Show questions">
          <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            all
          </button>
          {chips.map((f) => (
            <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        <ul className="pr-qs">
          {shown.map((q) => {
            const st = stateWords(q);
            const gap = q.why.some((w) => w.kind === "gap");
            return (
              <li key={q.id} className={gap ? "pr-q gap" : "pr-q"}>
                <span className="pr-qt">{q.text}</span>
                <span className="pr-why-row">
                  <WhyLine why={q.why} />
                  {q.addedBy === "you" ? <span className="pr-yours">yours</span> : null}
                </span>
                <span className={`pr-qs2 ${st.tone}`}>{st.text}</span>
                <span className="pr-qb">
                  {undo?.id === q.id ? (
                    <button type="button" className="pr-lnk quiet" onClick={back}>
                      undo{" "}<span className="sr">the practice of: {q.text}</span>
                    </button>
                  ) : null}
                  {q.addedBy === "you" ? (
                    <button type="button" className="pr-lnk quiet" onClick={() => void run(removeQuestion(q.id), () => setSaid("Question removed."))}>
                      remove<span className="sr">: {q.text}</span>
                    </button>
                  ) : null}
                  <button type="button" className="pr-lnk" onClick={() => practise(q)}>
                    practise<span className="sr">: {q.text}</span>
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : building ? (
        <Writing what="the questions" />
      ) : (
        <p className="pr-faint">{pack.questions.length ? "No question has that reason." : "No question yet. Write one in, or build the pack."}</p>
      )}
      <div className="pr-more">
        {rest > 0 ? (
          <>
            <button type="button" className="pr-lnk" onClick={() => setAll(true)}>
              + {rest} more
            </button>{" "}
            ·{" "}
          </>
        ) : null}
        {adding ? null : (
          <button ref={addBtn} type="button" className="pr-lnk" onClick={() => (setAdding(true), setTimeout(() => input.current?.focus(), 0))}>
            add a question
          </button>
        )}
      </div>
      {adding ? (
        <form className="pr-addq" onSubmit={add}>
          <label className="sr" htmlFor="pk-newq">
            Your question
          </label>
          <input id="pk-newq" ref={input} className="pr-in" value={draft} maxLength={500} placeholder="Write a question you expect" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} />
          <button type="submit" className="pr-btn g">
            Add
          </button>
          <button type="button" className="pr-lnk" onClick={() => setAdding(false)}>
            cancel
          </button>
        </form>
      ) : null}
      <div className="sr" role="status" aria-live="polite">
        {said}
      </div>
    </Card>
  );
}

// ---- the gap ---------------------------------------------------------------------------------------------------------------

export function Gaps({ pack, take, building, onError }: SectionProps & { building: boolean; onError: (m: string | null) => void }) {
  if (pack.gaps.length === 0) return null;
  const tick = (gap: string, done: boolean) => {
    const now = pack.gaps.filter((g) => (g.gap === gap ? done : g.done)).map((g) => g.gap);
    patchPack(pack.id, { gapsDone: now }).then(
      (p) => (onError(null), take(p)),
      (err: unknown) => onError(message(err)),
    );
  };
  return (
    <Card id="pk-gap" title={pack.gaps.length === 1 ? "The gap, honestly" : "The gaps, honestly"} small={pack.gaps.length === 1 ? `from the match: "${pack.gaps[0]?.gap ?? ""}"` : undefined} busy={building}>
      {pack.gaps.map((g, i) => (
        <article key={g.gap} className={`pr-gap${i ? " next" : ""}`} aria-label={g.gap}>
          {pack.gaps.length > 1 ? <p className="pr-gapname">from the match: "{g.gap}"</p> : null}
          <div className="pr-gapgrid">
            <div>
              <h4>Say</h4>
              <p className="pr-say">{g.say}</p>
            </div>
            <div>
              <h4>Before the day</h4>
              {g.study.length ? (
                <ul className="pr-chk">
                  {g.study.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ) : (
                <p className="pr-faint">Nothing to read first.</p>
              )}
            </div>
          </div>
          {g.askBack ? (
            <p className="pr-note">
              <b>Ask them back:</b> "{g.askBack}"
            </p>
          ) : null}
          <label className="pr-tick">
            <input type="checkbox" checked={g.done} onChange={(e) => tick(g.gap, e.target.checked)} /> prepared
            <span className="sr">: {g.gap}</span>
          </label>
        </article>
      ))}
    </Card>
  );
}

// ---- your stories for this one ---------------------------------------------------------------------------------------------

export function Stories({ pack, take, build, building, bank, onError }: SectionProps & { building: boolean; bank: { id: number; title: string }[] | null; onError: (m: string | null) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const missing = pack.missing.find((m) => m.part === "stories");
  const hasGap = pack.gaps.length > 0;
  const pick = (ask: string, value: string) => {
    const story = value === "" ? null : Number(value);
    setEdit(null);
    patchPack(pack.id, { storyMap: [{ ask, story }] }).then(
      (p) => {
        onError(null);
        take(p);
        setSaid(story === null ? `No story for: ${ask}` : `Story chosen for: ${ask}`);
      },
      (err: unknown) => onError(message(err)),
    );
  };
  const jump = () => document.getElementById("pk-gap")?.focus();
  return (
    <Card id="pk-st" title="Your stories for this one" small="from your story bank" busy={building}>
      {missing ? <Missing part="map your stories to the posting" reason={missing.reason} onTry={() => void build(true)} /> : null}
      {pack.stories.length ? (
        <table className="pr-cov">
          <thead>
            <tr>
              <th scope="col">They ask for</th>
              <th scope="col">Your story</th>
            </tr>
          </thead>
          <tbody>
            {pack.stories.map((s) => (
              <tr key={s.ask} className={s.story ? undefined : "miss"}>
                <td>{s.ask}</td>
                <td>
                  {edit === s.ask ? (
                    <select
                      className="pr-in pr-pick"
                      aria-label={`Story for: ${s.ask}`}
                      autoFocus
                      defaultValue={s.story?.id ?? ""}
                      onChange={(e) => pick(s.ask, e.target.value)}
                      onBlur={() => setEdit(null)}
                      onKeyDown={(e) => e.key === "Escape" && setEdit(null)}
                    >
                      <option value="">no story</option>
                      {(bank ?? []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <>
                      {s.story ? (
                        <>
                          <b>{s.story.title}</b>
                          {s.story.number ? ` · ${s.story.number}` : ""}
                        </>
                      ) : (
                        <>
                          no story
                          {hasGap ? (
                            <>
                              {" "}
                              ·{" "}
                              <button type="button" className="pr-lnk quiet" onClick={jump}>
                                see the gap
                              </button>
                            </>
                          ) : null}
                        </>
                      )}
                      {s.by === "you" ? <span className="pr-yours">your pick</span> : null}{" "}
                      <button type="button" className="pr-lnk pr-change" onClick={() => setEdit(s.ask)}>
                        {s.story ? "change" : "pick one"}
                        {" "}<span className="sr">story for: {s.ask}</span>
                      </button>
                      {s.note && !s.story ? <span className="pr-sm">{s.note}</span> : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : building ? (
        <Writing what="which of your stories fits" />
      ) : missing ? null : (
        <p className="pr-faint">{bank && bank.length === 0 ? "Your story bank is empty, so there is nothing to map yet." : "golem has not mapped what the posting asks for to your stories yet."}</p>
      )}
      <p className="pr-note">
        Each story is Situation, Task, Action, Result, with one number. Edit one and every pack uses it. <a href="#prep/stories">Open your stories</a>
      </p>
      <div className="sr" role="status" aria-live="polite">
        {said}
      </div>
    </Card>
  );
}

// ---- questions for them ---------------------------------------------------------------------------------------------------

export function AskThem({ pack, building }: { pack: Pack; building: boolean }) {
  return (
    <Card id="pk-ask" title="Questions for them" busy={building}>
      {pack.askThem.length ? (
        <ol className="pr-ask">
          {pack.askThem.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ol>
      ) : building ? (
        <Writing what="the questions to ask them" />
      ) : (
        <p className="pr-faint">None yet. Two good questions for them make the end of the interview yours.</p>
      )}
    </Card>
  );
}

// ---- money -------------------------------------------------------------------------------------------------------------------

export function Money({ pack, settings, onSettings, reload, onError }: { pack: Pack; settings: Settings | null; onSettings: (s: Settings) => void; reload: () => void; onError: (m: string | null) => void }) {
  const id = useId();
  const [text, setText] = useState(settings?.floor == null ? "" : String(settings.floor));
  const [state, setState] = useState<"idle" | "saved" | "bad">("idle");
  const [bad, setBad] = useState("");
  const have = useRef(settings?.floor ?? null);
  useEffect(() => {
    // The number arrives with the list; take it once, and never over what the person is typing.
    if (settings && have.current === null && settings.floor !== null && text === "") {
      have.current = settings.floor;
      setText(String(settings.floor));
    }
  }, [settings, text]);
  const save = () => {
    const t = text.replace(/[\s,]/g, "");
    const floor = t === "" ? null : Number(t);
    if (floor !== null && (!Number.isInteger(floor) || floor < 1)) {
      setState("bad");
      setBad("The floor is a whole number, like 95000.");
      return;
    }
    if (floor === have.current) return;
    setBad("");
    saveFloor(floor).then(
      (s) => {
        have.current = s.floor;
        onSettings(s);
        setState("saved");
        onError(null);
        reload();
      },
      (err: unknown) => {
        setState("bad");
        setBad(message(err));
      },
    );
  };
  const posting = pack.money.lines.filter((l) => l.kind === "posting");
  const pub = pack.money.lines.filter((l) => l.kind === "public");
  const say = pack.money.lines.filter((l) => l.kind === "say");
  return (
    <Card id="pk-money" title="Money" small="yours only, never sent">
      <dl className="pr-kv">
        <dt>the posting says</dt>
        <dd>{posting.length ? posting.map((l) => l.text).join("; ") : <span className="pr-faint">no figure in the posting</span>}</dd>
        <dt>a public figure</dt>
        <dd>
          {pub.length ? (
            pub.map((l) => (
              <span key={l.text}>
                {l.text} <Sup of={l.source === null ? [] : [l.source]} />
              </span>
            ))
          ) : (
            <span className="pr-faint">none found with a source</span>
          )}
        </dd>
        <dt>
          <label htmlFor={id}>your floor</label>
        </dt>
        <dd>
          <input
            id={id}
            className="pr-in pr-floor"
            inputMode="numeric"
            autoComplete="off"
            placeholder="set it"
            value={text}
            aria-describedby={`${id}-n`}
            aria-invalid={state === "bad" || undefined}
            onChange={(e) => (setText(e.target.value), setState("idle"))}
            onBlur={save}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), save())}
          />{" "}
          <span className="pr-saved" role="status">
            {state === "saved" ? "saved" : ""}
          </span>
        </dd>
      </dl>
      <p className="pr-note" id={`${id}-n`}>
        Stays on this Mac: no workflow gets it, and the printed page leaves it out.
      </p>
      {state === "bad" ? (
        <p className="pr-err" role="alert">
          {bad}
        </p>
      ) : null}
      {say.map((l) => (
        <p className="pr-note" key={l.text}>
          <b>If asked first:</b> {l.text}
        </p>
      ))}
    </Card>
  );
}

// ---- your notes ---------------------------------------------------------------------------------------------------------------

export function Notes({ pack, take, build, onError }: SectionProps & { onError: (m: string | null) => void }) {
  const id = useId();
  const [text, setText] = useState(pack.notes);
  const [state, setState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [said, setSaid] = useState("");
  const last = useRef(pack.notes);
  const save = useCallback(
    async (sent: string): Promise<boolean> => {
      if (sent === last.current) return true;
      setState("saving");
      try {
        const p = await patchPack(pack.id, { notes: sent });
        last.current = sent;
        setState((s) => (s === "saving" ? "saved" : s));
        take(p);
        onError(null);
        return true;
      } catch (err) {
        setState("error");
        onError(message(err));
        return false;
      }
    },
    [pack.id, take, onError],
  );
  useEffect(() => {
    if (text === last.current) return;
    setState("dirty");
    const t = setTimeout(() => void save(text), 900);
    return () => clearTimeout(t);
  }, [text, save]);
  const read = async () => {
    if (!(await save(text))) return;
    setSaid("");
    const asked = await build(true);
    if (!asked) return;
    setSaid(
      asked.pack.status === "building"
        ? "golem is reading your notes. The steps are at the top of the pack."
        : asked.pack.status === "waiting"
          ? `golem is not available${asked.golem.reason ? `: ${asked.golem.reason}` : ""}. Your notes are saved, and they are read when golem is back and you press this again.`
          : asked.pack.status === "failed"
            ? `golem could not read them: ${asked.pack.error ?? "it failed"}`
            : "",
    );
  };
  return (
    <Card id="pk-notes" title="Your notes" small="golem reads them for questions and the process">
      <label className="sr" htmlFor={id}>
        Your notes
      </label>
      <textarea
        id={id}
        className="pr-in pr-ta"
        rows={5}
        value={text}
        maxLength={20000}
        placeholder="Paste what you read elsewhere: an interview review site, a friend's account, the invite email. golem pulls out the questions and the process, and treats the text as data."
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save(text)}
      />
      <div className="pr-row">
        <button type="button" className="pr-btn g" onClick={() => void read()}>
          Read my notes
        </button>
        <span className="pr-saved" role="status">
          {state === "saving" ? "saving…" : state === "saved" && text ? "saved" : state === "error" ? "not saved" : ""}
        </span>
      </div>
      {said ? (
        <p className="pr-note" role="status">
          {said}
        </p>
      ) : null}
    </Card>
  );
}
