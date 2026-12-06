import { compare } from "bcryptjs";
import { createDecipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const COOKIE = "expansion_docto";
const MAX_AGE_SECONDS = 8 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const GENERIC = "No se pudo comprobar la clave.";
const DUMMY_HASH = "$2b$08$p5b6rnscPmLU7gTA11VYFuD2yfTLKdD..jz9APmjY781VQxfsUXny";

export function decryptDocument(payload: string, keyRaw: string): string {
  const key = Buffer.from(keyRaw, "base64url");
  if (key.length !== 32) return "";
  try {
    const raw = Buffer.from(payload.trim(), "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function loadDocument(): string {
  const key = process.env.EXPANSION_DOCUMENT_KEY ?? "";
  if (!key) return "";
  const candidates = [
    join(dirname(fileURLToPath(import.meta.url)), "expansion-document.enc"),
    join(process.cwd(), "api", "expansion-document.enc"),
  ];
  for (const path of candidates) {
    try {
      return decryptDocument(readFileSync(path, "utf8"), key);
    } catch {
      continue;
    }
  }
  return "";
}

type Bucket = { count: number; windowStart: number };
const failures = new Map<string, Bucket>();

export function resetExpansionLimitsForTests(): void {
  failures.clear();
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const first = forwarded.split(",")[0]?.trim();
  return first || "unknown";
}

function limited(ip: string): boolean {
  const bucket = failures.get(ip);
  if (!bucket) return false;
  if (Date.now() - bucket.windowStart >= WINDOW_MS) {
    failures.delete(ip);
    return false;
  }
  return bucket.count >= MAX_FAILURES;
}

function recordFailure(ip: string): void {
  const now = Date.now();
  const bucket = failures.get(ip);
  if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
    failures.set(ip, { count: 1, windowStart: now });
    return;
  }
  bucket.count += 1;
}

function clearFailures(ip: string): void {
  failures.delete(ip);
}

function failureDelayMs(): number {
  const raw = process.env.EXPANSION_FAILURE_DELAY_MS;
  if (raw === undefined || raw === "") return 1000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1000;
}

async function pauseAfterFailure(): Promise<void> {
  const delay = failureDelayMs();
  if (delay === 0) return;
  await new Promise((resolve) => setTimeout(resolve, delay));
}

function isSecure(request: Request): boolean {
  if (process.env.VERCEL) return true;
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}

function sign(exp: string, secret: string): string {
  return createHmac("sha256", secret).update(exp).digest("base64url");
}

function sessionValid(token: string, secret: string): boolean {
  if (!secret || !token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^\d+$/.test(exp)) return false;
  const expected = sign(exp, secret);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return false;
  return Number(exp) > Date.now();
}

function cookieValue(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === COOKIE) return trimmed.slice(eq + 1);
  }
  return null;
}

function hasSession(request: Request): boolean {
  const secret = process.env.EXPANSION_SESSION_SECRET ?? "";
  const token = cookieValue(request.headers.get("cookie"));
  return token !== null && sessionValid(token, secret);
}

function cookieHeader(value: string, maxAge: number, secure: boolean): string {
  const parts = [
    `${COOKIE}=${value}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/expansion-docto",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

async function passwordMatches(value: string): Promise<boolean> {
  const hash = process.env.EXPANSION_PASSWORD_HASH ?? "";
  const plain = process.env.EXPANSION_PASSWORD ?? "";
  const candidate = value.slice(0, 200);
  if (hash.startsWith("$2")) {
    try {
      return await compare(candidate, hash);
    } catch {
      await compare(candidate, DUMMY_HASH);
      return false;
    }
  }
  if (plain) {
    const left = createHash("sha256").update(candidate).digest();
    const right = createHash("sha256").update(plain).digest();
    return timingSafeEqual(left, right);
  }
  await compare(candidate, DUMMY_HASH);
  return false;
}

function htmlResponse(body: string, status: number, extra?: Headers): Response {
  const headers = extra ?? new Headers();
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  return new Response(body, { status, headers });
}

function loginPage(message: string): string {
  const notice = message
    ? `<p class="error" role="status">${message}</p>`
    : `<p class="error" role="status"></p>`;
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="googlebot" content="noindex, nofollow">
  <title>Plan de expansión DoctoHC</title>
  <link rel="icon" href="/src/favicon.webp" type="image/webp">
  <link rel="preconnect" href="https://api.fontshare.com" crossorigin>
  <link href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&display=swap" rel="stylesheet">
  <style>
    :root { --ink: #212529; --ink-soft: #495057; --muted: #6c757d; --line: #dee2e6; --blue: #0d6efd; --paper: #f6f7f9; }
    * { box-sizing: border-box; }
    body { margin: 0; color: var(--ink); background: var(--paper); font-family: Satoshi, "Helvetica Neue", Helvetica, Arial, sans-serif; line-height: 1.55; }
    .wrap { width: min(820px, calc(100% - 32px)); margin: 0 auto; }
    .gate { min-height: 100vh; display: grid; align-items: center; padding: 28px 0; }
    .card { background: #fff; border: 1px solid var(--line); border-radius: 20px; padding: 28px; }
    h1 { margin: 8px 0 0; font-size: 32px; letter-spacing: -0.03em; }
    .eyebrow { color: var(--blue); font-size: 12px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
    p { margin: 0; color: var(--ink-soft); }
    label { display: block; margin: 22px 0 8px; font-size: 14px; font-weight: 700; }
    input { width: 100%; border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; font: inherit; }
    button { margin-top: 14px; border: 0; border-radius: 999px; background: var(--blue); color: #fff; font: inherit; font-weight: 700; padding: 12px 18px; cursor: pointer; }
    .error { min-height: 1.4em; margin-top: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <section class="gate">
    <div class="wrap">
      <form class="card" method="post" action="/expansion-docto">
        <span class="eyebrow">Documento confidencial</span>
        <h1>Plan de expansión DoctoHC</h1>
        <p>El acceso es solo con clave.</p>
        <label for="clave">Clave</label>
        <input id="clave" name="clave" type="password" autocomplete="current-password" required>
        <button type="submit">Entrar</button>
        ${notice}
      </form>
    </div>
  </section>
</body>
</html>`;
}

function redirect(secure: boolean, clear: boolean, secret: string): Response {
  const headers = new Headers();
  headers.set("location", "/expansion-docto");
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  if (clear) {
    headers.set("set-cookie", cookieHeader("", 0, secure));
  } else {
    const exp = String(Date.now() + MAX_AGE_SECONDS * 1000);
    headers.set("set-cookie", cookieHeader(`${exp}.${sign(exp, secret)}`, MAX_AGE_SECONDS, secure));
  }
  return new Response(null, { status: 303, headers });
}

export async function handleExpansionRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return htmlResponse(loginPage(""), 405);
  }

  if (method === "GET" || method === "HEAD") {
    const documentHtml = loadDocument();
    if (hasSession(request) && documentHtml) return htmlResponse(method === "HEAD" ? "" : documentHtml, 200);
    return htmlResponse(method === "HEAD" ? "" : loginPage(""), 200);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    await pauseAfterFailure();
    return htmlResponse(loginPage(GENERIC), 401);
  }

  const secure = isSecure(request);
  if (form.get("salir") === "1") {
    return redirect(secure, true, process.env.EXPANSION_SESSION_SECRET ?? "");
  }

  const ip = clientIp(request);
  const clave = String(form.get("clave") ?? "");
  if (limited(ip)) {
    await passwordMatches(clave);
    await pauseAfterFailure();
    return htmlResponse(loginPage(GENERIC), 401);
  }

  const ok = await passwordMatches(clave);
  const secret = process.env.EXPANSION_SESSION_SECRET ?? "";
  if (!ok || !secret) {
    if (!ok) recordFailure(ip);
    await pauseAfterFailure();
    return htmlResponse(loginPage(GENERIC), 401);
  }

  clearFailures(ip);
  return redirect(secure, false, secret);
}

export async function GET(request: Request): Promise<Response> {
  return handleExpansionRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleExpansionRequest(request);
}

export default { fetch: handleExpansionRequest };
