/** Local Lantern server. Table rules are worker/room.js, the same module the Worker runs. */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { handleRequest } from "./worker/router.js";
import { memoryStorage } from "./worker/memory-storage.js";
import { TableRoom } from "./worker/room.js";

// Pages are served from the Astro build. Run `npm run build` first (`npm start` does).
const ROOT = fileURLToPath(new URL("./dist/", import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const rooms = new Map();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};


function facade(code) {
  if (!rooms.has(code)) rooms.set(code, new TableRoom(memoryStorage()));
  const room = rooms.get(code);
  return {
    create: () => room.create(),
    join: (token, payload) => room.join(token, payload),
    view: (token) => room.view(token),
    update: (token, body) => room.update(token, body),
    setShop: (token, body) => room.setShop(token, body),
    tradeBuyback: (token, body) => room.tradeBuyback(token, body),
    talk: (token, body) => room.talk(token, body),
    setOrder: (token, body) => room.setOrder(token, body),
    rollInitiative: (token, body) => room.rollInitiative(token, body),
    setVitals: (token, body) => room.setVitals(token, body),
    board: (token, body) => room.board(token, body),
    map: (token, body) => room.map(token, body),
    recap: (token, body) => room.recap(token, body),
  };
}

const env = {
  TABLE: {
    getByName(code) {
      return facade(code);
    },
  },
  ASSETS: {
    async fetch(request) {
      const url = new URL(request.url);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith("/")) pathname += "index.html";
      const relative = pathname.replace(/^\/+/, "");
      const root = ROOT.endsWith(sep) ? ROOT : `${ROOT}${sep}`;
      const file = normalize(join(root, relative));
      if (!file.startsWith(root)) return new Response("Not found", { status: 404 });
      try {
        const body = await readFile(file);
        const type = TYPES[extname(file)] || "application/octet-stream";
        return new Response(body, { headers: { "content-type": type } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  },
};

const server = createServer(async (req, res) => {
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const request = new Request(`http://${host}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: body.length && req.method !== "GET" && req.method !== "HEAD" ? body : undefined,
  });
  const response = await handleRequest(request, env);
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Lantern at http://127.0.0.1:${PORT}/`);
  console.log(`Player seat at http://127.0.0.1:${PORT}/player.html`);
  console.log(`DM screen at http://127.0.0.1:${PORT}/dm.html`);
});
