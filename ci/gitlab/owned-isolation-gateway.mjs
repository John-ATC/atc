import http from "node:http";

/** A forwarding gateway only: GoTrue issues/verifies tokens and PostgREST executes RLS.
 * @param {number} port @param {number} restPort @param {string} anon @param {string} service
 */
export async function startGateway(port, restPort, anon, service) {
  const server = http.createServer((request, response) => {
    const key = request.headers.apikey;
    if (key !== anon && key !== service) {
      response.writeHead(401, { "content-type": "application/json" }).end('{"error":"API key required"}');
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const auth = url.pathname.startsWith("/auth/v1/");
    const rest = url.pathname.startsWith("/rest/v1/");
    if (!auth && !rest) { response.writeHead(404).end(); return; }
    const upstream = http.request({ hostname: "docker", port: auth ? 19999 : restPort,
      method: request.method, path: url.pathname.slice(8) + url.search,
      headers: { ...request.headers, host: `docker:${auth ? 19999 : restPort}` },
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
