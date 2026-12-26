import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

export type ApiHandler = (request: Request) => Promise<Response>;

type Asset = {
  type: string;
  etag: string;
  cacheControl: string;
  body: Buffer;
  br?: Buffer;
  gzip?: Buffer;
};

const maxBodyBytes = 1_048_576;
const apexHost = "mobileapp.cl";
const canonicalHost = "www.mobileapp.cl";
const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};
const compressible = new Set([".css", ".html", ".js", ".json", ".svg", ".txt", ".xml"]);

/** Carga dist/ en memoria al arrancar: el sitio es pequeño y así solo se sirven archivos conocidos. */
export function loadAssets(root: string): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = `/${relative(root, file).split(sep).join("/")}`;
    const extension = extname(file).toLowerCase();
    const body = readFileSync(file);
    const asset: Asset = {
      type: contentTypes[extension] ?? "application/octet-stream",
      etag: `W/"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`,
      // Vite pone un hash en el nombre de lo que deja en /assets/.
      cacheControl: path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
      body,
    };
    if (compressible.has(extension)) {
      asset.br = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
      asset.gzip = gzipSync(body);
    }
    assets.set(path, asset);
  }
  return assets;
}

/** Igual que en Vercel, cada archivo api/<nombre>.ts responde en /api/<nombre>. */
export async function loadApi(directory: string): Promise<Map<string, ApiHandler>> {
  const handlers = new Map<string, ApiHandler>();
  if (!existsSync(directory)) return handlers;
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".ts")) continue;
    const module = await import(pathToFileURL(join(directory, file)).href);
    const handler = module.default?.fetch;
    if (typeof handler !== "function") throw new Error(`api/${file} no exporta default { fetch }`);
    handlers.set(`/api/${file.slice(0, -3)}`, handler);
  }
  const expansion = handlers.get("/api/expansion-docto");
  if (expansion) {
    handlers.set("/expansion-docto", expansion);
    handlers.set("/expansion-docto/", expansion);
  }
  return handlers;
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** Cloud Run agrega la IP real al final; lo anterior lo puede inventar quien hace la petición. */
function trustedIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const all = Array.isArray(forwarded) ? forwarded.join(",") : (forwarded ?? "");
  return all.split(",").at(-1)?.trim() || req.socket.remoteAddress || "unknown";
}

function toRequest(req: IncomingMessage, url: URL, body: Buffer): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const ip = trustedIp(req);
  headers.set("x-forwarded-for", ip);
  headers.set("x-real-ip", ip);
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url, { method, headers, body: hasBody ? new Uint8Array(body) : undefined });
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= maxBodyBytes) chunks.push(chunk as Buffer);
  }
  return size > maxBodyBytes ? null : Buffer.concat(chunks);
}

function sendText(res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(text);
}

function sendAsset(req: IncomingMessage, res: ServerResponse, asset: Asset): void {
  const headers: Record<string, string> = {
    "content-type": asset.type,
    "cache-control": asset.cacheControl,
    etag: asset.etag,
    "x-content-type-options": "nosniff",
  };
  if (asset.br) headers.vary = "accept-encoding";
  const known = first(req.headers["if-none-match"]).split(",").map((tag) => tag.trim());
  if (known.includes(asset.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const accepted = first(req.headers["accept-encoding"]);
  let body = asset.body;
  if (asset.br && /\bbr\b/.test(accepted)) {
    body = asset.br;
    headers["content-encoding"] = "br";
  } else if (asset.gzip && /\bgzip\b/.test(accepted)) {
    body = asset.gzip;
    headers["content-encoding"] = "gzip";
  }
  headers["content-length"] = String(body.length);
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

export function createApp(assets: Map<string, Asset>, api: Map<string, ApiHandler>): Server {
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const proto = first(req.headers["x-forwarded-proto"]).split(",")[0]?.trim() === "https" ? "https" : "http";
    const host = first(req.headers.host) || "localhost";
    // Concatenar en vez de resolver: una ruta como //otro.sitio no debe cambiar el host.
    const target = req.url?.startsWith("/") ? req.url : "/";
    let url: URL;
    let path: string;
    try {
      url = new URL(`${proto}://${host}${target}`);
      path = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, "Solicitud no válida.");
      return;
    }

    if (url.hostname === apexHost) {
      sendText(res, 308, "", { location: `https://${canonicalHost}${url.pathname}${url.search}` });
      return;
    }

    const handler = api.get(path);
    if (handler) {
      const body = await readBody(req);
      if (!body) {
        sendText(res, 413, "La solicitud es demasiado grande.");
        return;
      }
      const response = await handler(toRequest(req, url, body));
      res.statusCode = response.status;
      response.headers.forEach((value, name) => {
        if (name !== "set-cookie") res.setHeader(name, value);
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) res.setHeader("set-cookie", cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Método no permitido.", { allow: "GET, HEAD" });
      return;
    }

    const asset = assets.get(path.endsWith("/") ? `${path}index.html` : path);
    if (asset) {
      sendAsset(req, res, asset);
      return;
    }
    if (assets.has(`${path}/index.html`)) {
      sendText(res, 308, "", { location: `${url.pathname.replace(/^\/+/, "/")}/${url.search}` });
      return;
    }
    sendText(res, 404, "Página no encontrada.");
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error(error);
      if (res.headersSent) res.destroy();
      else sendText(res, 500, "Ocurrió un error. Inténtalo de nuevo en unos minutos.");
    });
  });
}
