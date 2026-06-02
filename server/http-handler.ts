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

export function createHttpHandler(opts: {
  publicCompiled: string;
  publicStatic: string;
  onReset: () => void;
}) {
  const { publicCompiled, publicStatic, onReset } = opts;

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
