// TypeScript's content mappers use JSON-RPC with byte lengths, as in the
// Language Server Protocol. A read can end anywhere, even inside a UTF-8 character.
/** @param {(body: string) => void} receive */
export function readMessages(receive) {
  /** @type {Buffer | undefined} */
  let header;
  let remaining = 0;
  /** @type {Buffer[]} */
  const parts = [];

  return (/** @type {Buffer} */ chunk) => {
    if (header) {
      chunk = Buffer.concat([header, chunk]);
      header = undefined;
    }
    let start = 0;
    while (start < chunk.length) {
      if (!remaining) {
        const end = chunk.indexOf("\r\n\r\n", start);
        if (end < 0) {
          header = chunk.subarray(start);
          return;
        }
        const fields = chunk.toString("latin1", start, end);
        remaining = Number(/content-length: *(\d+)/i.exec(fields)?.[1]);
        start = end + 4;
      }
      const end = start + remaining;
      if (end > chunk.length) {
        if (start < chunk.length) parts.push(chunk.subarray(start));
        remaining = end - chunk.length;
        return;
      }
      if (parts.length) {
        parts.push(chunk.subarray(start, end));
        receive(Buffer.concat(parts).toString("utf8"));
        parts.length = 0;
      } else {
        receive(chunk.toString("utf8", start, end));
      }
      start = end;
      remaining = 0;
    }
  };
}

/** @param {object} message */
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};

/** @param {(method: string, params: any) => unknown} handle */
export function serve(handle) {
  process.stdin.on(
    "data",
    readMessages((body) => {
      const { id, method, params } = JSON.parse(body);
      // Notifications, which have no id, need no answer.
      if (id === undefined) return;
      try {
        send({ id, result: handle(method, params) });
      } catch (error) {
        send({ id, error: { code: -32603, message: String(error) } });
      }
    }),
  );
}
