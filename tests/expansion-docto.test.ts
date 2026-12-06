import assert from "node:assert/strict";
import { hashSync } from "bcryptjs";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decryptDocument, handleExpansionRequest, resetExpansionLimitsForTests } from "../api/expansion-docto.ts";

const secret = "test-session-secret";
const password = "clave-de-prueba";

function configure() {
  process.env.EXPANSION_FAILURE_DELAY_MS = "0";
  process.env.EXPANSION_SESSION_SECRET = secret;
  process.env.EXPANSION_PASSWORD_HASH = hashSync(password, 4);
  delete process.env.EXPANSION_PASSWORD;
  delete process.env.EXPANSION_DOCUMENT_KEY;
  delete process.env.VERCEL;
  resetExpansionLimitsForTests();
}

function get(cookie = "", ip = "203.0.113.10") {
  return handleExpansionRequest(new Request("https://www.mobileapp.cl/expansion-docto", {
    headers: {
      cookie,
      "x-forwarded-for": ip,
    },
  }));
}

function post(fields: Record<string, string>, ip = "203.0.113.10", cookie = "") {
  return handleExpansionRequest(new Request("https://www.mobileapp.cl/expansion-docto", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
      "x-forwarded-for": ip,
    },
    body: new URLSearchParams(fields),
  }));
}

test("sin cookie no entrega el documento", async () => {
  configure();
  const response = await get();
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.match(body, /name="clave"/);
  assert.equal(body.includes("El cargo"), false);
  assert.equal(body.includes("6.592"), false);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("set-cookie"), null);
});

test("clave incorrecta responde un mensaje genérico", async () => {
  configure();
  const response = await post({ clave: "otra" }, "203.0.113.20");
  const body = await response.text();
  assert.equal(response.status, 401);
  assert.match(body, /No se pudo comprobar la clave/);
  assert.equal(body.includes("El cargo"), false);
  assert.equal(body.includes("6.592"), false);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("clave correcta fija la cookie y, sin la clave del documento, no entrega el texto", async () => {
  configure();
  const response = await post({ clave: password }, "203.0.113.30");
  assert.equal(response.status, 303);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /expansion_docto=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Max-Age=28800/);
  assert.equal(await response.text(), "");
  const pair = cookie.split(";")[0] ?? "";
  const page = await get(pair, "203.0.113.30");
  const body = await page.text();
  assert.equal(page.status, 200);
  assert.equal(body.includes("El cargo"), false);
  assert.equal(body.includes("6.592"), false);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("el archivo del documento no está en claro", () => {
  const payload = readFileSync(new URL("../api/expansion-document.enc", import.meta.url), "utf8");
  assert.equal(payload.includes("El cargo"), false);
  assert.equal(payload.includes("6.592"), false);
});

test("el documento solo se abre con su clave", () => {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plain = "<p>El cargo</p><p>USD 6.592,00</p>";
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  assert.equal(decryptDocument(payload, key.toString("base64url")), plain);
  assert.equal(decryptDocument(payload, randomBytes(32).toString("base64url")), "");
});

test("una cookie alterada no abre el documento", async () => {
  configure();
  const exp = String(Date.now() + 60_000);
  const forged = `expansion_docto=${exp}.firma-falsa`;
  const response = await get(forged, "203.0.113.40");
  const body = await response.text();
  assert.equal(body.includes("El cargo"), false);
});

test("el sexto intento en 15 minutos no entrega el documento", async () => {
  configure();
  const ip = "203.0.113.50";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await post({ clave: "otra" }, ip);
    assert.equal(failed.status, 401);
  }
  const blocked = await post({ clave: password }, ip);
  const body = await blocked.text();
  assert.equal(blocked.status, 401);
  assert.match(body, /No se pudo comprobar la clave/);
  assert.equal(body.includes("El cargo"), false);
  assert.equal(blocked.headers.get("set-cookie"), null);
});

test("salir borra la cookie", async () => {
  configure();
  const exp = String(Date.now() + 60_000);
  const signature = createHmac("sha256", secret).update(exp).digest("base64url");
  const response = await post({ salir: "1" }, "203.0.113.60", `expansion_docto=${exp}.${signature}`);
  assert.equal(response.status, 303);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /Max-Age=0/);
  assert.match(cookie, /HttpOnly/);
});
