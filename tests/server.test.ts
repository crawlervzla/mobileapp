import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { createApp, loadApi, loadAssets, type ApiHandler } from "../server/app.ts";

const root = mkdtempSync(join(tmpdir(), "mobileapp-dist-"));
mkdirSync(join(root, "servicios"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), "<h1>Inicio</h1>");
writeFileSync(join(root, "servicios", "index.html"), "<h1>Servicios</h1>");
writeFileSync(join(root, "assets", "main-abc.js"), "console.log(1)");

let seen: Request | undefined;
const probe: ApiHandler = async (incoming) => {
  seen = incoming;
  return new Response(await incoming.text(), { status: 201, headers: { "set-cookie": "a=1" } });
};

const app = createApp(loadAssets(root), new Map([["/api/probe", probe]]));
before(() => new Promise<void>((done) => app.listen(0, "127.0.0.1", done)));
after(() => app.close());

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
function call(path: string, headers: Record<string, string> = {}, method = "GET", body = ""): Promise<Reply> {
  const { port } = app.address() as AddressInfo;
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: "www.mobileapp.cl", ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

test("sirve las páginas y completa la barra final", async () => {
  assert.equal((await call("/")).body, "<h1>Inicio</h1>");
  assert.equal((await call("/servicios/")).body, "<h1>Servicios</h1>");
  const redirect = await call("/servicios?a=1");
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "/servicios/?a=1");
  const outside = await call("//servicios");
  assert.ok(!outside.headers.location?.startsWith("//"));
});

test("el dominio sin www redirige a www", async () => {
  const redirect = await call("/servicios/?a=1", { host: "mobileapp.cl" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "https://www.mobileapp.cl/servicios/?a=1");
});

test("no entrega archivos fuera de dist", async () => {
  for (const path of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json", "/no-existe"]) {
    assert.equal((await call(path)).status, 404, path);
  }
  assert.equal((await call("/%")).status, 400);
});

test("comprime, revalida y guarda en caché los assets con hash", async () => {
  const asset = await call("/assets/main-abc.js", { "accept-encoding": "gzip, br" });
  assert.equal(asset.headers["content-encoding"], "br");
  assert.match(asset.headers["cache-control"] ?? "", /immutable/);
  const page = await call("/");
  assert.match(page.headers["cache-control"] ?? "", /max-age=0/);
  assert.equal((await call("/", { "if-none-match": page.headers.etag ?? "" })).status, 304);
});

test("la función recibe la IP que agrega Cloud Run y no la inventada", async () => {
  const reply = await call("/api/probe", {
    "x-forwarded-for": "1.1.1.1, 203.0.113.9",
    "x-real-ip": "1.1.1.1",
    "x-forwarded-proto": "https",
  }, "POST", "hola");
  assert.equal(reply.status, 201);
  assert.equal(reply.body, "hola");
  assert.deepEqual(reply.headers["set-cookie"], ["a=1"]);
  assert.equal(seen?.headers.get("x-forwarded-for"), "203.0.113.9");
  assert.equal(seen?.headers.get("x-real-ip"), "203.0.113.9");
  assert.equal(seen?.url, "https://www.mobileapp.cl/api/probe");
});

test("monta las funciones reales de api/", async () => {
  const api = await loadApi(resolve("api"));
  for (const path of ["/api/leads", "/api/expansion-docto", "/expansion-docto", "/expansion-docto/"]) {
    assert.ok(api.has(path), path);
  }
});
