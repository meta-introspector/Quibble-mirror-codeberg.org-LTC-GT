/**
 * HTTP request handler for serving the UI.
 *
 * Serves from two roots: compiled output (publicCompiled) first, falling back
 * to source static assets (publicStatic). Unknown paths fall back to index.html
 * for SPA client-side routing.
 *
 */

import { type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";

/** Minimal structural view of a Corestore + Hypercore, enough to stream a file. */
interface FileCore {
  ready(): Promise<void>;
  update(opts: { wait: boolean }): Promise<unknown>;
  get(index: number): Promise<Uint8Array>;
  length: number;
  byteLength: number;
}
export interface FileStore {
  get(key: Buffer): FileCore;
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Only mime types that are safe to render inline on the app's origin; anything
// else (especially text/html, image/svg+xml) downloads as an attachment so a
// peer-supplied file can never execute as a same-origin document.
const INLINE_MEDIA_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "application/pdf",
]);

const MEDIA_ROUTE_RE = /^\/media\/([0-9a-f]{64})$/;
const MEDIA_REPLICATION_TIMEOUT_MS = 30_000;

/** Streams a file's Hypercore blocks as an HTTP response (GET /media/<coreKeyHex>). */
async function serveMediaFile(
  store: FileStore,
  coreKeyHex: string,
  url: URL,
  res: ServerResponse,
) {
  const core = store.get(Buffer.from(coreKeyHex, "hex"));
  await core.ready();

  // The file may have been uploaded by a peer we haven't replicated from yet;
  // wait for blocks, but don't hold the request open forever.
  if (core.length === 0) {
    const replicated = await Promise.race([
      core.update({ wait: true }).then(() => true),
      new Promise<false>((resolve) =>
        setTimeout(() => resolve(false), MEDIA_REPLICATION_TIMEOUT_MS),
      ),
    ]);
    if (!replicated || core.length === 0) {
      res.writeHead(504, { "Content-Type": "text/plain" });
      res.end("File not available from any connected peer yet.");
      return;
    }
  }

  const requestedMime = url.searchParams.get("mime") || "";
  const inline = INLINE_MEDIA_MIMES.has(requestedMime);
  const name = (url.searchParams.get("name") || "download.bin").replace(
    /[^a-zA-Z0-9._-]/g,
    "_",
  );

  res.writeHead(200, {
    "Content-Type": inline ? requestedMime : "application/octet-stream",
    "Content-Length": core.byteLength,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
    "X-Content-Type-Options": "nosniff",
  });

  for (let i = 0; i < core.length; i++) {
    const block = await core.get(i);
    if (!res.write(block)) {
      await new Promise((resolve) => res.once("drain", resolve));
    }
  }
  res.end();
}

export function createHttpHandler(opts: {
  publicCompiled: string;
  publicStatic: string;
  onReset: () => void;
  getStore: () => FileStore | null;
}) {
  const { publicCompiled, publicStatic, onReset, getStore } = opts;

  return (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, max-age=0",
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    if (req.method === "POST" && req.url === "/__reset-local-db") {
      onReset();
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const mediaMatch = req.method === "GET" && url.pathname.match(MEDIA_ROUTE_RE);
    if (mediaMatch) {
      const store = getStore();
      if (!store) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("P2P node is still starting up.");
        return;
      }
      serveMediaFile(store, mediaMatch[1], url, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }

    const urlPath = req.url ?? "/";
    let filePath = join(
      publicCompiled,
      urlPath === "/" ? "index.html" : urlPath,
    );

    // Security: don't escape the public roots
    const inCompiled = filePath.startsWith(publicCompiled);
    const inStatic = join(
      publicStatic,
      urlPath === "/" ? "index.html" : urlPath,
    ).startsWith(publicStatic);
    if (!inCompiled && !inStatic) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    try {
      // Try compiled output first, fall back to source static assets
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        const staticPath = join(
          publicStatic,
          urlPath === "/" ? "index.html" : urlPath,
        );
        if (existsSync(staticPath) && !statSync(staticPath).isDirectory()) {
          filePath = staticPath;
        } else {
          filePath = join(publicStatic, "index.html");
        }
      }
      const data = readFileSync(filePath);
      const ext = extname(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  };
}
