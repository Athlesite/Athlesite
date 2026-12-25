/**
 * How a request leaves this program: straight to the one platform it was given, over a connection opened here, and nowhere else.
 *
 * NOT `fetch`, ON PURPOSE. Node's fetch and its default agents can be told by the environment to go through a proxy, also for this
 * computer's own address, and a proxy would read the publisher's key in every request. This opens the socket itself, so no such setting
 * reaches it. It follows no redirect, keeps no connection, and refuses any address but the platform's before anything is sent.
 */
import { request } from "node:http";
import { connect } from "node:net";

export type Sent = { status: number; body: AsyncIterable<Uint8Array> | null };
export type Send = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal: AbortSignal }) => Promise<Sent>;

export function directTo(apiUrl: string): Send {
  const { hostname, port, origin, protocol } = new URL(apiUrl);
  if (protocol !== "http:" || hostname !== "127.0.0.1" || origin !== apiUrl) throw new Error("not the address of a local platform");
  return (url, { method, headers, body, signal }) => new Promise((resolve, reject) => {
    if (!url.startsWith(`${apiUrl}/`)) throw new Error("not this platform's address");
    const sent = request({
      method, headers: { ...headers, connection: "close" }, signal,
      host: hostname, port, path: url.slice(apiUrl.length),
      createConnection: () => connect({ host: hostname, port: Number(port) }),
    }, (response) => resolve({ status: response.statusCode ?? 0, body: response }));
    sent.on("error", reject);
    sent.end(body);
  });
}
