// Outbound gate for container mode's "provider" network policy: HTTPS CONNECT
// to an exact list of hostnames on port 443, nothing else.
import { createServer } from "node:http";
import { connect, isIP } from "node:net";

const allowed = new Set((process.env.FORCE_EGRESS_ALLOW ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
const server = createServer((_request, response) => response.writeHead(403).end("Only HTTPS to allowed hosts.\n"));

server.on("connect", (request, client, head) => {
  const match = /^([a-z0-9.-]+):(\d+)$/i.exec(request.url ?? "");
  const host = match?.[1].toLowerCase();
  client.on("error", () => {});
  if (!host || match[2] !== "443" || isIP(host) || !allowed.has(host)) {
    console.error("denied " + JSON.stringify(request.url));
    client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const upstream = connect(443, host, () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on("error", () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  client.on("close", () => upstream.destroy());
});

server.listen(Number(process.env.FORCE_EGRESS_PORT ?? 8080), process.env.FORCE_EGRESS_HOST ?? "0.0.0.0",
  () => console.log("listening " + server.address().port));
