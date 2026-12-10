import http from "node:http";

/** A forwarding gateway only: GoTrue issues/verifies tokens, PostgREST and the storage service execute RLS.
 * @param {number} port @param {number} restPort @param {string} anon @param {string} service
 * @param {number} [storagePort] only the database the storage service is bound to forwards to it
 */
export async function startGateway(port, restPort, anon, service, storagePort) {
  const server = http.createServer((request, response) => {
    const key = request.headers.apikey;
    if (key !== anon && key !== service) {
      response.writeHead(401, { "content-type": "application/json" }).end('{"error":"API key required"}');
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const auth = url.pathname.startsWith("/auth/v1/");
    const rest = url.pathname.startsWith("/rest/v1/");
    const storage = storagePort !== undefined && url.pathname.startsWith("/storage/v1/");
    if (!auth && !rest && !storage) { response.writeHead(404).end(); return; }
    const upstreamPort = auth ? 19999 : storage ? storagePort : restPort;
    const upstream = http.request({ hostname: "docker", port: upstreamPort,
      method: request.method, path: url.pathname.slice(storage ? 11 : 8) + url.search,
      headers: { ...request.headers, host: `docker:${upstreamPort}` },
      timeout: 30_000,
    }, incoming => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.pipe(response);
    });
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.on("aborted", () => upstream.destroy());
    request.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

/** Acknowledges what the Inngest client posts and keeps none of it: a route that enqueues a job
 * must be able to finish, and no event may leave the job. @param {number} port */
export async function startEventSink(port) {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.method !== "POST" || !request.url?.startsWith("/e/")) { response.writeHead(404).end(); return; }
      response.writeHead(200, { "content-type": "application/json" }).end('{"ids":["discarded-by-isolation-job"],"status":200}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
