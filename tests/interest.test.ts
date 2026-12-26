import assert from "node:assert/strict";
import test from "node:test";
import { handleInterestRequest, type InterestStore } from "../api/interest.ts";
import { emptyCounts, interestConsentVersion, parseInterest, type ContactRecord } from "../src/interest.ts";

const reaction = {
  action: "react",
  project: "noachcenter",
  kind: "me_gusta",
  visitor: "5f0c2f0e-6a53-4d2e-9d3a-0d2f6a1b7c11",
  active: true,
};
const contact = {
  action: "register",
  project: "docto",
  kind: "interesado",
  fullName: "Camila Rojas",
  email: "Camila@Empresa.com",
  phone: "",
  participation: "Aún no lo sé",
  message: "",
  consent: true,
  companyWebsite: "",
};

test("normaliza el correo y deja nulo lo que no se escribió", () => {
  const parsed = parseInterest(contact) as ContactRecord;
  assert.equal(parsed.email, "camila@empresa.com");
  assert.equal(parsed.phone, null);
  assert.equal(parsed.message, null);
});

test("acepta solo WhatsApp, pero exige al menos un medio de contacto", () => {
  assert.ok(parseInterest({ ...contact, email: "", phone: "+56 9 1234 5678" }));
  assert.equal(parseInterest({ ...contact, email: "", phone: "" }), null);
});

test("exige consentimiento y un proyecto del portafolio", () => {
  assert.equal(parseInterest({ ...contact, consent: false }), null);
  assert.equal(parseInterest({ ...reaction, project: "otro" }), null);
  assert.equal(parseInterest({ ...contact, kind: "me_gusta" }), null);
});

test("devuelve el conteo sin exigir origen", async () => {
  const response = await handleInterestRequest(new Request("http://127.0.0.1/api/interest"), store());
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).counts, emptyCounts());
});

test("una reacción guarda y devuelve el conteo nuevo", async () => {
  const response = await handleInterestRequest(post(reaction), store());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).counts.noachcenter.me_gusta, 1);
});

test("rechaza un origen ajeno", async () => {
  const response = await handleInterestRequest(post(reaction, "https://ejemplo-ajeno.test"), store());
  assert.equal(response.status, 403);
});

test("un registro guarda la versión vigente del aviso", async () => {
  let version = "";
  const response = await handleInterestRequest(post(contact), {
    ...store(),
    register: async (_contact, meta) => {
      version = meta.consentVersion;
      return "saved";
    },
  });
  assert.equal(response.status, 201);
  assert.equal(version, interestConsentVersion);
});

test("el campo oculto con contenido no se guarda", async () => {
  let called = false;
  const response = await handleInterestRequest(post({ ...contact, companyWebsite: "https://spam.example" }), {
    ...store(),
    register: async () => {
      called = true;
      return "saved";
    },
  });
  assert.equal(response.status, 200);
  assert.equal(called, false);
});

test("los límites responden 429", async () => {
  const limited: InterestStore = { ...store(), react: async () => "limited", register: async () => "limited" };
  assert.equal((await handleInterestRequest(post(reaction), limited)).status, 429);
  assert.equal((await handleInterestRequest(post(contact), limited)).status, 429);
});

test("una vista previa de Vercel no escribe", async (t) => {
  const previous = process.env.VERCEL_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  });
  process.env.VERCEL_ENV = "preview";
  assert.equal((await handleInterestRequest(post(contact), store())).status, 503);
});

test("un fallo del almacenamiento responde sin detalles internos", async () => {
  const response = await handleInterestRequest(post(contact), {
    ...store(),
    register: async () => {
      throw new Error("detalle-interno");
    },
  });
  assert.equal(response.status, 502);
  assert.equal(JSON.stringify(await response.json()).includes("detalle-interno"), false);
});

function store(): InterestStore {
  const counts = emptyCounts();
  return {
    counts: async () => counts,
    react: async (item) => {
      counts[item.project][item.kind] += item.active ? 1 : -1;
      return "saved";
    },
    register: async () => "saved",
  };
}

function post(body: unknown, origin = "http://127.0.0.1"): Request {
  return new Request("http://127.0.0.1/api/interest", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
}
