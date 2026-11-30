import { useCallback, useEffect, useRef, useState } from "react";
import { After } from "./prep-after.tsx";
import { cancelPack, fetchPack, fetchPrint, followPack, refreshPack, type Asked, type GolemState, type Pack, type PrintView, type Settings } from "./prep-api.ts";
import { PrintPage } from "./prep-print.tsx";
import { AskThem, Found, Gaps, How, Money, Notes, Questions, SourcesProvider, Stories, type SectionProps } from "./prep-sections.tsx";
import { drillHash } from "./routes.ts";
import { GLYPH, inDays, longDay, roundLine, timeRange } from "./prep-words.ts";
import { message } from "./words.ts";

/** The pack of one id: loaded, followed while it builds, and told to build again. */
function usePack(id: number, golemNow: GolemState | null, onChanged: () => void, stamp: number) {
  const [pack, setPack] = useState<Pack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [golem, setGolem] = useState<GolemState | null>(golemNow);
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  const reload = useCallback(() => {
    fetchPack(id).then(
      (p) => (setPack(p), setError(null)),
      (err: unknown) => setError(message(err)),
    );
  }, [id]);
  // A newer stamp says the pack changed elsewhere (a rehearsal answered a question): read it again.
  useEffect(reload, [reload, stamp]);
  const building = pack?.status === "building";
  useEffect(() => {
    if (!building) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      fetchPack(id).then(
        (p) => {
          setPack(p);
          changed.current();
        },
        () => undefined,
      );
    };
    // Poll while the stream is not there; the stream is the way, the poll is the fallback.
    const poll = () => {
      fetchPack(id).then(
        (p) => {
          setPack(p);
          if (p.status === "building") timer = setTimeout(poll, 2000);
          else changed.current();
        },
        () => (timer = setTimeout(poll, 4000)),
      );
    };
    followPack(id, setPack, stop.signal).then(finish, (err: unknown) => {
      if (!stop.signal.aborted) timer = setTimeout(poll, 1000);
      void err;
    });
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [id, building]);
  const take = useCallback((p: Pack) => setPack(p), []);
  const ask = useCallback(
    async (reuse: boolean): Promise<Asked | null> => {
      try {
        const a = await refreshPack(id, reuse);
        setPack(a.pack);
        setGolem(a.golem);
        setError(null);
        changed.current();
        return a;
      } catch (err) {
        setError(message(err));
        return null;
      }
    },
    [id],
  );
  return { pack, error, setError, golem, reload, take, ask };
}

/** The Ready bar: what is done, what is not, and each part jumps to its place. */
function Ready({ pack }: { pack: Pack }) {
  const ids: Record<string, string> = { company: "pk-co", process: "pk-how", questions: "pk-q", stories: "pk-st", gaps: "pk-gap", ask: "pk-ask", money: "pk-money" };
  const go = (key: string) => {
    const el = document.getElementById(ids[key] ?? "");
    if (!el) return;
    el.scrollIntoView?.({ behavior: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    el.focus({ preventScroll: true });
  };
  return (
    <div className="pr-ready" role="group" aria-label="Ready">
      <span className="pr-rl">Ready</span>
      {pack.ready.items.map((i) => (
        <button key={i.key} type="button" className={i.state} onClick={() => go(i.key)}>
          <span aria-hidden="true">{GLYPH[i.state]} </span>
          {i.label}
          {" "}<span className="sr">{i.state === "ok" ? "done" : i.state === "half" ? "partly done" : "not done"}, go to it</span>
        </button>
      ))}
    </div>
  );
}

/** The live steps of a build, from the server's events. */
function Steps({ pack }: { pack: Pack }) {
  const steps = pack.steps.length ? pack.steps : [{ key: "ask", title: "Asking golem", status: "running" }];
  return (
    <ol className="pr-build">
      {steps.map((s) => (
        <li key={s.key} className={s.status === "done" ? "done" : s.status === "failed" ? "bad" : "now"}>
          {s.title}
          <span className="pr-sm">{s.status === "done" ? "done" : s.status === "failed" ? "could not" : "working on it"}</span>
        </li>
      ))}
    </ol>
  );
}

/** What the state of the pack says, above its sections. Nothing here is ever disabled: it explains and offers the next step. */
function State({ pack, golem, again, stop, said }: { pack: Pack; golem: GolemState | null; again: (reuse: boolean) => void; stop: () => void; said: Asked | null }) {
  const has = pack.questions.length > 0 || pack.facts.length > 0;
  if (pack.status === "building") {
    return (
      <div className="pr-state building" role="status">
        <p className="pr-st-h">{has ? "Refreshing the pack" : "golem is building this pack"}</p>
        <p>{has ? "What you see stays until the new pack is ready. Your notes, ticks and practice are kept." : "It reads about the company, then writes the questions. This takes a few minutes; you can leave this page."}</p>
        <Steps pack={pack} />
        <button type="button" className="pr-btn g" onClick={stop}>
          Stop
        </button>
      </div>
    );
  }
  if (pack.status === "waiting") {
    const why = pack.error ?? golem?.reason ?? null;
    return (
      <div className="pr-state waiting" role="status">
        <p className="pr-st-h">This pack is waiting for golem</p>
        <p>{why ? `golem is not available: ${why.replace(/[.\s]+$/, "")}.` : "golem has not built this pack yet."} Nothing is lost: your notes, your floor and your debriefs work as usual, and the pack builds when you ask.</p>
        {said && said.pack.status === "waiting" ? <p className="pr-again">Asked again: golem is still not available{said.golem.reason ? ` (${said.golem.reason})` : ""}. Start golem, then press the button once more.</p> : null}
        <button type="button" className="pr-btn p" onClick={() => again(false)}>
          Build now
        </button>
      </div>
    );
  }
  if (pack.status === "failed") {
    return (
      <div className="pr-state failed" role="alert">
        <p className="pr-st-h">The build failed</p>
        <p>{pack.error ?? "golem did not say why."}{has ? " The pack below is the last good one." : ""}</p>
        <button type="button" className="pr-btn p" onClick={() => again(false)}>
          Try again
        </button>
      </div>
    );
  }
  if (pack.status === "canceled") {
    return (
      <div className="pr-state canceled" role="status">
        <p className="pr-st-h">You stopped the build</p>
        <p>{has ? "The pack below is the last one that was built." : "Nothing was built."} Build it again whenever you like.</p>
        <button type="button" className="pr-btn p" onClick={() => again(false)}>
          Build again
        </button>
      </div>
    );
  }
  return null;
}

function Head({ pack, onPrint, printing }: { pack: Pack; onPrint: () => void; printing: boolean }) {
  const i = pack.interview;
  const usual = pack.kind === "usual";
  const when = i?.date ? `${longDay(i.date)}${timeRange(i.time, i.minutes) ? ` · ${timeRange(i.time, i.minutes)}` : ""}${pack.daysTo !== null ? ` · ${inDays(pack.daysTo)}` : ""}` : usual ? "Without a posting" : "No interview date yet";
  const sub = usual ? "Twenty minutes of the questions every interview asks: your pitch, a failure, a conflict, why you are leaving." : [roundLine(i, pack.round), i?.place.trim() || ""].filter(Boolean).join(" · ");
  return (
    <div className="pr-hd">
      <div>
        <div className="pr-date">{when}</div>
        <h2 id="pk-title" className="pr-title" tabIndex={-1}>
          {usual ? "The usual questions" : `${pack.company}, ${pack.title}`}
        </h2>
        <div className="pr-subline">{sub}</div>
      </div>
      <div className="pr-pact">
        <a className="pr-btn p" href={drillHash(usual || pack.application === null ? { kind: "usual" } : { kind: "card", application: pack.application }, "/new")}>
          Rehearse 20 min
        </a>
        <button type="button" className="pr-btn g" onClick={onPrint} aria-busy={printing}>
          {printing ? "Preparing the page…" : "Print the one-pager"}
        </button>
      </div>
    </div>
  );
}

/** A pack on screen, whatever its state: the header, the Ready bar, the sections. */
export function PackScreen({ id, stamp = 0, settings, onSettings, golem, bank, onChanged }: { id: number; stamp?: number; settings: Settings | null; onSettings: (s: Settings) => void; golem: GolemState | null; bank: { id: number; title: string }[] | null; onChanged: () => void }) {
  const { pack, error, setError, golem: golemSaid, reload, take, ask } = usePack(id, golem, onChanged, stamp);
  const [srcOpen, setSrcOpen] = useState(false);
  const [mark, setMark] = useState<number | null>(null);
  const [said, setSaid] = useState<Asked | null>(null);
  const [print, setPrint] = useState<PrintView | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const again = useCallback(
    async (reuse: boolean) => {
      setSaid(null);
      const a = await ask(reuse);
      setSaid(a);
      return a;
    },
    [ask],
  );

  const startPrint = () => {
    setPrinting(true);
    setPrintError(null);
    fetchPrint(id).then(
      (v) => {
        setPrint(v);
        setPrinting(false);
      },
      (err: unknown) => {
        setPrintError(message(err));
        setPrinting(false);
      },
    );
  };
  // The print view is in the page, hidden on screen; print it when it is there, and take it away after.
  useEffect(() => {
    if (!print) return;
    const done = () => setPrint(null);
    window.addEventListener("afterprint", done);
    document.body.classList.add("pr-printing");
    const t = setTimeout(() => {
      try {
        window.print();
      } catch {
        setPrintError("This browser could not open its print window.");
      }
    }, 60);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
      document.body.classList.remove("pr-printing");
    };
  }, [print]);

  if (!pack) {
    return (
      <div className="pr-load" role="status">
        {error ?? "Loading the pack…"}
        {error ? (
          <>
            {" "}
            <button type="button" className="pr-lnk" onClick={reload}>
              try again
            </button>
          </>
        ) : null}
      </div>
    );
  }
  const usual = pack.kind === "usual";
  const building = pack.status === "building";
  const content = pack.facts.length > 0 || pack.questions.length > 0 || pack.process.length > 0 || pack.missing.length > 0;
  const props: SectionProps = { pack, take, reload, build: again };
  const showContent = content || building;
  const pending = !content && building;
  return (
    <SourcesProvider
      value={{
        show: (n) => {
          setSrcOpen(true);
          setMark(n);
          document.getElementById("pk-co")?.scrollIntoView?.({ block: "nearest" });
        },
      }}
    >
      <Head pack={pack} onPrint={startPrint} printing={printing} />
      {printError ? (
        <p className="pr-err" role="alert">
          {printError}
        </p>
      ) : null}
      {error ? (
        <p className="pr-err" role="alert">
          {error}
        </p>
      ) : null}
      <State pack={pack} golem={golemSaid ?? golem} again={(r) => void again(r)} stop={() => void cancelPack(id).then(reload, (e: unknown) => setError(message(e)))} said={said} />
      {content ? <Ready pack={pack} /> : null}
      <div className={showContent || usual ? "pr-grid" : "pr-grid solo"}>
        {showContent || usual ? <div className="pr-col">
          {usual ? (
            <Questions {...props} building={building} onError={setError} />
          ) : (
            <>
              {showContent ? <Found {...props} building={pending} srcOpen={srcOpen} setSrcOpen={setSrcOpen} mark={mark} /> : null}
              {showContent ? <How pack={pack} building={pending} /> : null}
              {showContent ? <Questions {...props} building={pending} onError={setError} /> : null}
              {showContent ? <Gaps {...props} building={pending} onError={setError} /> : null}
            </>
          )}
          {usual ? <Notes {...props} onError={setError} /> : null}
        </div> : null}
        {usual ? null : (
          <div className="pr-col">
            {showContent ? <Stories {...props} building={pending} bank={bank} onError={setError} /> : null}
            {showContent ? <AskThem pack={pack} building={pending} /> : null}
            <Money pack={pack} settings={settings} onSettings={onSettings} reload={reload} onError={setError} />
            <Notes {...props} onError={setError} />
            <After pack={pack} reload={reload} />
          </div>
        )}
      </div>
      {print ? <PrintPage view={print} /> : null}
    </SourcesProvider>
  );
}
