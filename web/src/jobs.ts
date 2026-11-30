import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, fetchMcp, followBatch, followSearch, scoreMatches, startSearch, stopScoring, type BatchView, type Bounds, type McpState, type SearchView } from "./api.ts";
import { message } from "./words.ts";

/** Scoring a batch of waiting postings: start it, follow it live, stop it. `onDone` runs when a batch ends. */
export function useScoring(onDone: () => void) {
  const [batch, setBatch] = useState<BatchView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  const follow = useCallback(() => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    followBatch((b) => {
      if (ctl.signal.aborted) return;
      setBatch(b);
      if (b.state !== "running") {
        abort.current = null;
        done.current();
      }
    }, ctl.signal).catch((e: unknown) => {
      if (!ctl.signal.aborted) setProblem(`Lost contact with the batch: ${message(e)}`);
    });
  }, []);
  useEffect(() => () => abort.current?.abort(), []);

  // A batch the server already runs when the page opens: show it and follow it. (The stream says nothing when there is none.)
  useEffect(() => {
    const ctl = new AbortController();
    followBatch((b) => {
      if (b.state === "running" && !abort.current) {
        setBatch(b);
        follow();
      }
      ctl.abort();
    }, ctl.signal).catch(() => undefined);
    return () => ctl.abort();
  }, [follow]);

  /** Start a batch (the best `limit`, or one posting). Rejects with the sentence the page shows, which it also keeps as `problem`. */
  const start = useCallback(
    async (body: { bounds?: Bounds; limit?: number; posting?: number }): Promise<void> => {
      setProblem(null);
      try {
        const b = await scoreMatches(body);
        if (b.state === "running") {
          setBatch(b);
          follow();
        } else {
          throw new Error("Nothing is waiting to be scored.");
        }
      } catch (e) {
        const text = e instanceof ApiError && e.golem === false ? `golem is not available: ${e.message}` : message(e);
        setProblem(text);
        throw new Error(text);
      }
    },
    [follow],
  );

  const stop = useCallback(() => void stopScoring().catch((e: unknown) => setProblem(message(e))), []);
  const clear = useCallback(() => {
    setBatch((b) => (b && b.state === "running" ? b : null));
    setProblem(null);
  }, []);
  return { batch, problem, setProblem, start, stop, clear };
}

/** "Search more sources": the sites' state (what is left of today's cap), the search as it runs, and what it said. */
export function useSearch(onNew: () => void) {
  const [mcp, setMcp] = useState<McpState["mcp"] | null>(null);
  const [search, setSearch] = useState<SearchView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const news = useRef(onNew);
  useEffect(() => {
    news.current = onNew;
  }, [onNew]);

  const read = useCallback(async (): Promise<McpState | null> => {
    try {
      const s = await fetchMcp();
      if (alive.current) setMcp(s.mcp);
      return s;
    } catch {
      return null;
    }
  }, []);

  const follow = useCallback(() => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    followSearch((s) => {
      if (ctl.signal.aborted || !alive.current) return;
      setSearch(s);
      if (s.state === "done") {
        void read();
        if (s.sites.some((x) => x.added > 0)) news.current();
      }
    }, ctl.signal).catch((e: unknown) => {
      if (!ctl.signal.aborted && alive.current) setProblem(`Lost contact with the search: ${message(e)}`);
    });
  }, [read]);

  useEffect(() => {
    alive.current = true;
    fetchMcp().then(
      (s) => {
        if (!alive.current) return;
        setMcp(s.mcp);
        if (s.search?.state === "running") {
          setSearch(s.search);
          follow();
        }
      },
      () => undefined,
    );
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, [follow]);

  const start = useCallback(async (): Promise<void> => {
    setProblem(null);
    try {
      const s = await startSearch();
      setSearch(s);
      follow();
    } catch (e) {
      setProblem(message(e));
    }
  }, [follow]);

  const clear = useCallback(() => {
    setSearch((s) => (s && s.state === "running" ? s : null));
    setProblem(null);
  }, []);
  return { mcp, search, problem, setProblem, start, clear };
}
