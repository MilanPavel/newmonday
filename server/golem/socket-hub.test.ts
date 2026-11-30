import { expect, test } from "bun:test";
import { GolemUnavailable, isSocketConnectError, offHub, socketHub, type SocketConnection } from "./hub.ts";
import type { GolemRuns } from "./types.ts";

const PATH = "/nowhere/golem.sock";
const runs = {} as GolemRuns;

test("no socket file: not reachable, no connect, tries again until the file is there", async () => {
  let there = false;
  let connects = 0;
  let status = "connected";
  const conn: SocketConnection = { runs, close: () => undefined, state: () => ({ status }) };
  const hub = socketHub({ socketPath: PATH, exists: () => there, connect: () => (connects++, conn), startMs: 5, maxMs: 20 });
  hub.start();
  await expect(hub.get()).rejects.toThrow(/^golem is not reachable: no daemon is listening on \/nowhere\/golem.sock/);
  await Bun.sleep(40);
  expect(connects).toBe(0);
  there = true;
  await Bun.sleep(60);
  expect(connects).toBe(1);
  await hub.get();
  // A drop is reported while the link is down, and clears by itself.
  status = "reconnecting";
  await expect(hub.get()).rejects.toBeInstanceOf(GolemUnavailable);
  status = "connected";
  await hub.get();
  hub.stop();
});

test("a connect that throws is kept as the reason and retried", async () => {
  let fail = true;
  const conn: SocketConnection = { runs, close: () => undefined, state: () => ({ status: "connected" }) };
  const hub = socketHub({
    socketPath: PATH,
    exists: () => true,
    connect: () => {
      if (fail) throw new Error("boom");
      return conn;
    },
    startMs: 5,
    maxMs: 10,
  });
  hub.start();
  await expect(hub.get()).rejects.toThrow("golem is not reachable: boom");
  fail = false;
  await Bun.sleep(40);
  await hub.get();
  hub.stop();
});

test("off says why", async () => {
  await expect(offHub().get()).rejects.toThrow("golem is not reachable: switched off for this server");
});

test("only a failed connect to the socket path is dropped", () => {
  expect(isSocketConnectError(Object.assign(new Error("x"), { syscall: "connect", address: PATH }), PATH)).toBe(true);
  expect(isSocketConnectError(Object.assign(new Error("x"), { syscall: "connect", address: "/other" }), PATH)).toBe(false);
  expect(isSocketConnectError(new Error("x"), PATH)).toBe(false);
});
