import { useState } from "react";
import "./admin.css";
import { getPeople, setRole, type Person } from "./admin-api.ts";
import type { AdminNeeds } from "./admin-needs.ts";
import type { Stats } from "./api.ts";
import { Problems } from "./brief-card.tsx";
import { SourcesScreen } from "./sources.tsx";
import { parseRoute, SECTIONS, sectionOfTab, type SectionKey } from "./sources-route.ts";
import { Failed, Skeleton, useLoad } from "./sources-ui.tsx";
import { hourText, plural } from "./words.ts";

export type AdminSection = "health" | "people" | SectionKey;

/** The side list, in order. */
export const SIDE_LIST: { key: AdminSection; label: string; href: string }[] = [
  { key: "health", label: "Health", href: "#admin/health" },
  { key: "sources", label: SECTIONS.sources.label, href: "#admin/sources" },
  { key: "companies", label: SECTIONS.companies.label, href: "#admin/companies" },
  { key: "run", label: SECTIONS.run.label, href: "#admin/run" },
  { key: "people", label: "People", href: "#admin/people" },
];

/** Which side entry a hash opens: `#admin` is Health; the old `#sources…` links open the entry their tab belongs to (a bare `#sources` is the run). */
export function adminSectionOf(hash: string): AdminSection {
  const key = hash.replace(/^#\/?/, "");
  if (/^sources([/?]|$)/.test(key)) return sectionOfTab(parseRoute(hash).tab);
  const [, section = ""] = key.split("?")[0]!.split("/");
  if (section === "people") return "people";
  return section in SECTIONS ? (section as SectionKey) : "health";
}

const TITLES: Record<AdminSection, string> = { health: "Health", people: "People", sources: SECTIONS.sources.label, companies: SECTIONS.companies.label, run: SECTIONS.run.label };

/** The Admin part: its side list and the page of the entry that is open. Shown to an admin only (the App sends a member to Today). */
export function AdminScreen({ hash, stats, needs }: { hash: string; stats: Stats; needs: AdminNeeds }) {
  const section = adminSectionOf(hash);
  const screen = section === "sources" || section === "companies" || section === "run";
  return (
    <div className="adminw">
      <nav className="aside" aria-label="Admin">
        <h2>Admin</h2>
        {SIDE_LIST.map((e) => (
          <a key={e.key} href={e.href} className={e.key === section ? "on" : undefined} aria-current={e.key === section ? "page" : undefined}>
            {e.label}
            {e.key === "health" && needs.total > 0 ? (
              <span className="cnt" title={`${needs.total} need${needs.total === 1 ? "s" : ""} you`}>
                {needs.total}
              </span>
            ) : null}
          </a>
        ))}
      </nav>
      <div className="adminc">
        <section className="view" data-route={screen ? "sources" : "admin"} aria-labelledby="view-title">
          <h1 className="page-title" id="view-title">
            {TITLES[section]}
          </h1>
          {section === "health" ? <Health stats={stats} needs={needs} /> : section === "people" ? <People /> : <SourcesScreen />}
        </section>
      </div>
    </div>
  );
}

/** A simple page for now: how many problems the last run had, and where to read about them. Later tickets add the tiles. */
function Health({ stats, needs }: { stats: Stats; needs: AdminNeeds }) {
  const n = needs.problems.length;
  return (
    <>
      <p className="adm-sub">One look: is everything coming in? Only what needs a person is shown here.</p>
      {!needs.ready ? (
        <p role="status">Reading…</p>
      ) : (
        <div className={n > 0 ? "adm-box bad" : "adm-box"}>
          <p>
            <b>{n === 0 ? "The last run had no problems." : `The last run had ${plural(n, "problem")}.`}</b>
          </p>
          <Problems list={needs.problems} />
          {needs.feeds > 0 ? (
            <p>
              {plural(needs.feeds, "feed")} failed or came back wrong at the last read. <a href="#admin/sources/feeds">Open Feeds</a>.
            </p>
          ) : null}
          <p>
            <a href="#admin/run">Runs and log</a> has each run, step by step. The next run is at {hourText(stats.nightHour)}.
          </p>
        </div>
      )}
    </>
  );
}

/** The people and their role. An admin changes a role; the last admin stays, and the page says so. */
function People() {
  const load = useLoad(getPeople, "people");
  const [note, setNote] = useState<string | null>(null);
  const change = async (p: Person) => {
    setNote(null);
    try {
      load.set(await setRole(p.id, p.role === "admin" ? "member" : "admin"));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };
  if (load.error && !load.data) return <Failed what="The people" error={load.error} onRetry={load.reload} />;
  if (!load.data) return <Skeleton rows={3} label="Reading the people" />;
  return (
    <>
      <p className="adm-sub">Who uses this newMonday. Only an admin sees the Admin part and any message about sources.</p>
      <table className="adm-people">
        <thead>
          <tr>
            <th>Person</th>
            <th>Role</th>
            <th>Sees</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {load.data.map((p) => (
            <tr key={p.id}>
              <td>
                <b>{p.name.trim() || `Person ${p.id}`}</b>
                {p.you ? " (you)" : ""}
              </td>
              <td>{p.role}</td>
              <td>{p.role === "admin" ? "Today, Pipeline, Interview prep, Admin" : "Today, Pipeline, Interview prep"}</td>
              <td>
                <button type="button" onClick={() => void change(p)}>
                  {p.role === "admin" ? "Make member" : "Make admin"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {note ? (
        <p className="adm-note" role="alert">
          {note}
        </p>
      ) : null}
    </>
  );
}
