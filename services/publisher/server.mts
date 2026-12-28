/**
 * The publisher over HTTP. Two questions, POST /v1/publish and POST /v1/check, each with the athlete's own token and the five reviewed
 * values. GET /healthz says that it runs. Nothing else exists. Listens on this computer only (config.mts).
 *
 * WHO HAS SHOWN NOTHING GETS LITTLE. Without something that looks like a token nothing is read. A body must arrive within seconds, only
 * so many are read at once, and the one that has taken longest makes room. How much is worked on at once is in publish.mts. Counting
 * requests by address is not done here: behind a host's front door this program sees one address only. That belongs to the front door.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { PublisherConfig } from "./config.mts";
import type { Log } from "./log.mts";
import { createPlatform } from "./platform.mts";
import { createPublisher, type Reply } from "./publish.mts";

const MOST_BYTES = 4096;
const MOST_READING = 64;
const MOST_CONNECTIONS = 512;
const ARRIVE_MS = 5_000;
const TOKEN = /^Bearer ([A-Za-z0-9._~+/-]{1,8192}=*)$/;

/** The body as text, empty when it is too long, or null when it did not arrive. */
function read(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => { size += chunk.length; if (size <= MOST_BYTES) chunks.push(chunk); });
    req.on("end", () => resolve(size > MOST_BYTES ? "" : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
    req.on("aborted", () => resolve(null));
    req.on("close", () => resolve(null)); // after "end" this changes nothing
  });
}

export async function startPublisherServer(config: PublisherConfig, log: Log) {
  const publisher = createPublisher({ platform: createPlatform(config), log });
  /** Oldest first. */
  const reading = new Set<IncomingMessage>();
  let closing = false;

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const { origin } = req.headers;
    // A page from anywhere not listed is not answered at all.
    if (origin !== undefined && !config.allowedOrigins.includes(origin)) return void res.writeHead(403).end();
    const headers: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin", ...(origin ? { "access-control-allow-origin": origin } : {}) };
    const say = (status: number, body: unknown) => void res.writeHead(status, { ...headers, "content-type": "application/json" }).end(JSON.stringify(body));

    if (req.method === "GET" && req.url === "/healthz") return say(closing ? 503 : 200, { ok: !closing });
    const work = req.url === "/v1/publish" ? publisher.publish : req.url === "/v1/check" ? publisher.check : null;
    if (work === null) return say(404, { message: "not found" });
    if (req.method === "OPTIONS") return void res.writeHead(204, { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "600" }).end();
    if (req.method !== "POST") return say(405, { message: "POST only" });
    if (closing) return say(503, { outcome: "unknown" });
    const token = TOKEN.exec(req.headers.authorization ?? "")?.[1] ?? null;
    if (token === null) {
      headers.connection = "close"; // whatever else it was going to send is not waited for
      return say(401, { outcome: "unknown", code: "SIGN_IN", detail: null });
    }

    try {
      if (reading.size >= MOST_READING) for (const oldest of reading) { oldest.destroy(); reading.delete(oldest); break; }
      reading.add(req);
      const text = await read(req).finally(() => reading.delete(req));
      if (text === null) return;
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = null; }
      const reply: Reply = await work(token, body);
      say(reply.status, reply.body);
    } catch (error) {
      // A fault of this program says nothing about the attempt.
      log({ event: "fault", name: error instanceof Error ? error.name : "unknown" });
      if (!res.headersSent) say(500, { outcome: "unknown" });
    }
  }

  const server = createServer({ requestTimeout: ARRIVE_MS, headersTimeout: ARRIVE_MS, connectionsCheckingInterval: 1_000 }, (req, res) => void answer(req, res));
  server.maxConnections = MOST_CONNECTIONS;
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(config.port, "127.0.0.1", resolve); });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    /** Takes nothing new and lets what is under way end. What does not is finished later by `check`. */
    async close() {
      closing = true;
      const done = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      await done;
    },
  };
}
