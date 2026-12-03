import { useEffect, useState } from "react";
import { fetchRemoteOne, type RemotePosting } from "./remote-api.ts";
import { clockOf, contractWords, kindWords, payWords, sourceWords } from "./remote-words.ts";

type Row = { label: string; value: string; stated: boolean; source: RemotePosting["facts"]["pay"]["source"] };

function rowsOf(p: RemotePosting): Row[] {
  const f = p.facts;
  const h = f.hours;
  const hoursStated = h.state !== "unknown";
  const hours =
    h.state === "async"
      ? "no fixed hours (async)"
      : h.state === "unknown"
        ? ""
        : [h.state === "core" && h.teamFrom !== null && h.teamTo !== null ? `core ${clockOf(h.teamFrom * 60)}–${clockOf(h.teamTo * 60)} ${h.teamZone}` : `team in ${h.teamZone}`, h.yourFrom !== null && h.yourTo !== null ? `${clockOf(h.yourFrom)}–${clockOf(h.yourTo)} your time` : "", h.together !== null ? `${h.together} h together` : ""].filter(Boolean).join(" · ");
  const travel = f.travel.text || (f.travel.count !== null ? `${f.travel.count} a year` : "");
  return [
    { label: "Can hire me", value: f.canHire.why, stated: f.canHire.answer !== "unclear", source: f.hiring.source },
    { label: "Contract", value: contractWords(f), stated: f.contract.kind !== "", source: f.contract.source },
    { label: "Hours", value: hours, stated: hoursStated, source: h.source },
    { label: "Pay", value: payWords(f), stated: f.pay.shown, source: f.pay.source },
    { label: "Travel", value: travel, stated: travel !== "", source: f.travel.source },
    { label: "Kind of remote", value: kindWords(f), stated: f.kind.value !== "", source: f.kind.source },
    ...f.extras.map((x) => ({ label: "Extra", value: x.text, stated: true, source: "posting" as const })),
  ];
}

/** The block on top of a remote job's side panel: each fact with where it was read from, or "not stated: ask". */
export function RemoteFactsBlock({ posting }: { posting: RemotePosting }) {
  return (
    <section className="rf" aria-labelledby={`rf-${posting.id}`}>
      <h3 id={`rf-${posting.id}`}>Remote facts</h3>
      <table className="rf-t">
        <tbody>
          {rowsOf(posting).map((r, i) => (
            <tr key={`${r.label}${i}`} className={r.stated ? undefined : "ask"}>
              <th scope="row">{r.label}</th>
              <td>{r.stated ? r.value : "—"}</td>
              <td>{sourceWords(r.source, r.stated)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rf-note">Read from the posting by patterns, without a model. “Not stated: ask” means the posting does not say; ask the company.</p>
    </section>
  );
}

/**
 * The remote posting behind an open panel: the one the list holds, else the one it held a moment ago (a filter turned on hides it from the
 * list, the panel stays), else read from the server. `undefined` while it loads, null when it is not a remote posting.
 */
export function useRemotePosting(id: number | null, known: RemotePosting[]): RemotePosting | null | undefined {
  const inList = id === null ? null : (known.find((p) => p.id === id) ?? null);
  const [kept, setKept] = useState<RemotePosting | null>(null);
  // Keeping what the list held is state set while rendering, the way React asks for a value derived from props.
  if (inList && kept !== inList) setKept(inList);
  const held = kept && kept.id === id ? kept : null;
  const [got, setGot] = useState<{ id: number; posting: RemotePosting | null } | null>(null);
  const need = id !== null && !inList && !held;
  useEffect(() => {
    if (!need) return;
    let alive = true;
    void fetchRemoteOne(id).then((posting) => alive && setGot({ id, posting }));
    return () => {
      alive = false;
    };
  }, [id, need]);
  if (id === null) return null;
  if (inList ?? held) return inList ?? held;
  return got && got.id === id ? got.posting : undefined;
}
