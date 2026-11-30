import { createPortal } from "react-dom";
import type { PrintView } from "./prep-api.ts";
import { longDay, roundLine, timeRange } from "./prep-words.ts";

const host = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const refs = (ns: number[]): string => (ns.length ? ` [${ns.join(", ")}]` : "");

/**
 * The one-pager: the pack in a compact form, on its own page when printed. It sits in the page as the last child of the body,
 * invisible on screen; the print style hides the app and shows this alone. Your number is not in it.
 */
export function PrintPage({ view }: { view: PrintView }) {
  const i = view.interview;
  const when = i?.date ? `${longDay(i.date)}${timeRange(i.time, i.minutes) ? `, ${timeRange(i.time, i.minutes)}` : ""}` : "";
  const where = i?.place.trim() ?? "";
  return createPortal(
    <article className="pr-print" aria-hidden="true" data-testid="print-page">
      <header>
        <p className="pr-print-k">Interview prep · newMonday</p>
        <h1>{view.company ? `${view.company}, ${view.title}` : view.title}</h1>
        <p className="pr-print-sub">{[when, view.company ? roundLine(i, view.round) : "", where].filter(Boolean).join(" · ")}</p>
        {view.partial.length ? <p className="pr-print-warn">Partial pack: {view.partial.join("; ")}</p> : null}
      </header>
      <div className="pr-print-cols">
        {view.facts.length ? (
          <section>
            <h2>What golem found</h2>
            <ul>
              {view.facts.map((f) => (
                <li key={f.text}>
                  {f.text}
                  {refs(f.sources)}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {view.process.length ? (
          <section>
            <h2>How they interview</h2>
            <ol>
              {view.process.map((p) => (
                <li key={p.name}>
                  <b>{p.name}</b> {p.detail}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {view.questions.length ? (
          <section>
            <h2>Likely questions</h2>
            <ol>
              {view.questions.map((q) => (
                <li key={q.text}>
                  {q.text}
                  {q.why ? <i> ({q.why})</i> : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {view.stories.length ? (
          <section>
            <h2>Your stories</h2>
            <ul>
              {view.stories.map((s) => (
                <li key={s.ask}>
                  {s.ask}: {s.story ? <b>{s.story}</b> : <i>no story</i>}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {view.gaps.length ? (
          <section>
            <h2>The gap, honestly</h2>
            {view.gaps.map((g) => (
              <div key={g.gap}>
                <p>
                  <b>{g.gap}.</b> {g.say}
                </p>
                {g.askBack ? <p>Ask back: {g.askBack}</p> : null}
              </div>
            ))}
          </section>
        ) : null}
        {view.askThem.length ? (
          <section>
            <h2>Questions for them</h2>
            <ol>
              {view.askThem.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ol>
          </section>
        ) : null}
        {view.money.length ? (
          <section>
            <h2>Money</h2>
            <ul>
              {view.money.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {view.sources.length ? (
          <section>
            <h2>Sources</h2>
            <p className="pr-print-src">
              {view.sources.map((s) => (
                <span key={s.n}>
                  [{s.n}] {s.title || host(s.url)}, {host(s.url)}{" "}
                </span>
              ))}
            </p>
          </section>
        ) : null}
      </div>
    </article>,
    document.body,
  );
}
