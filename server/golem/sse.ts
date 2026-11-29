/** One server-sent event as it came on the wire. */
export type SseMessage = { id: string | null; event: string; data: string };

/**
 * Reads server-sent events from a response body. Comment lines (`: keepalive`) and `retry:` are
 * dropped. Throws `idle` when nothing, not even a keepalive, arrives for `idleMs`.
 */
export async function* readSse(body: ReadableStream<Uint8Array>, idleMs: number): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let id: string | null = null;
  let event = "";
  let data: string[] = [];

  const line = (text: string): SseMessage | null => {
    if (text === "") {
      const message = data.length > 0 ? { id, event: event || "message", data: data.join("\n") } : null;
      event = "";
      data = [];
      return message;
    }
    if (text.startsWith(":")) return null;
    const colon = text.indexOf(":");
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "id") id = value;
    else if (field === "event") event = value;
    else if (field === "data") data.push(value);
    return null;
  };

  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("the event stream went quiet")), idleMs);
      });
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (chunk.done) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let m = /\r\n|\n|\r/.exec(buffer); m !== null; m = /\r\n|\n|\r/.exec(buffer)) {
        const text = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        const message = line(text);
        if (message !== null) yield message;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
