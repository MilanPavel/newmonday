import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// B.109: the real entry, started with a GOLEM_HOME that holds no daemon. Never the owner's ~/.golem, port or data.
const ENTRY = join(import.meta.dir, "main.ts");

type Today = { golem: { available: boolean; reason: string | null } };

let procs: Array<ReturnType<typeof Bun.spawn>> = [];
let daemons: Server[] = [];
let dirs: string[] = [];

afterEach(() => {
  for (const p of procs) p.kill();
  for (const d of daemons) d.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  procs = [];
  daemons = [];
  dirs = [];
});

const tmp = (): string => {
  // Short: a Unix socket path may be at most 104 bytes on a Mac.
  const dir = mkdtempSync(join(tmpdir(), "nm-"));
  dirs.push(dir);
  return dir;
};

async function start(env: Record<string, string>): Promise<{ url: string; exited: () => boolean; stderr: () => Promise<string> }> {
  const home = tmp();
  const proc = Bun.spawn(["bun", ENTRY], {
    env: { PATH: process.env["PATH"] ?? "", HOME: home, NEWMONDAY_PORT: "0", NEWMONDAY_DATA: join(home, "nm.db"), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  let exited = false;
  void proc.exited.then(() => {
    exited = true;
  });
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const deadline = Date.now() + 15000;
  while (!/http:\/\/127\.0\.0\.1:\d+/.test(seen)) {
    if (Date.now() > deadline || exited) throw new Error(`the server did not start: ${seen}`);
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(seen)![0];
  return { url, exited: () => exited, stderr: () => new Response(proc.stderr as ReadableStream).text() };
}

const today = async (url: string): Promise<Today> => (await (await fetch(`${url}/api/today`)).json()) as Today;

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 12000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v) || Date.now() > end) return v;
    await Bun.sleep(100);
  }
}

/** A daemon that answers `hello` and nothing else, listening on `path`. */
function daemon(path: string): Promise<void> {
  const server = createServer((socket) => {
    let buffer = "";
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, end)) as { id: number; method: string };
        buffer = buffer.slice(end + 1);
        const result = message.method === "hello" ? { protocol_major: 2, protocol_minor: 188, local_ui: false } : {};
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
      }
    });
  });
  daemons.push(server);
  return new Promise((resolve) => server.listen(path, resolve));
}

test("with no daemon socket the server serves, says golem is not reachable, and connects when the socket appears", async () => {
  const golemHome = tmp();
  const server = await start({ GOLEM_HOME: golemHome });
  const first = await today(server.url);
  expect(first.golem.available).toBe(false);
  expect(first.golem.reason).toMatch(/^golem is not reachable/);
  // It stays up while it tries in the background.
  await Bun.sleep(1500);
  expect(server.exited()).toBe(false);
  expect((await today(server.url)).golem.available).toBe(false);

  mkdirSync(join(golemHome, "run"), { recursive: true });
  await daemon(join(golemHome, "run", "golem.sock"));
  const later = await until(() => today(server.url), (t) => t.golem.available);
  expect(later.golem).toMatchObject({ available: true, reason: null });
  expect(server.exited()).toBe(false);
});

test("a socket file nobody listens on does not end the process either", async () => {
  const golemHome = tmp();
  mkdirSync(join(golemHome, "run"), { recursive: true });
  writeFileSync(join(golemHome, "run", "golem.sock"), "");
  const server = await start({ GOLEM_HOME: golemHome });
  expect((await today(server.url)).golem.available).toBe(false);
  await Bun.sleep(1500);
  expect(server.exited()).toBe(false);
  expect((await today(server.url)).golem.available).toBe(false);
});

test("NEWMONDAY_GOLEM=off starts with no golem connection and says why", async () => {
  const golemHome = tmp();
  mkdirSync(join(golemHome, "run"), { recursive: true });
  let connections = 0;
  const path = join(golemHome, "run", "golem.sock");
  const spy = createServer((s) => {
    connections += 1;
    s.destroy();
  });
  daemons.push(spy);
  await new Promise<void>((r) => spy.listen(path, r));
  const server = await start({ GOLEM_HOME: golemHome, NEWMONDAY_GOLEM: "off" });
  const t = await today(server.url);
  expect(t.golem).toMatchObject({ available: false, reason: "golem is not reachable: switched off for this server" });
  await Bun.sleep(1500);
  expect(connections).toBe(0);
  expect(server.exited()).toBe(false);
});
