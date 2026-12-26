import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  emptyCounts,
  interestConsentVersion,
  parseInterest,
  type ContactRecord,
  type Counts,
  type ReactionRecord,
} from "../src/interest.ts";
import { json, originAllowed, readEnv, readJson } from "../src/server/http.ts";

export type InterestStore = {
  counts: () => Promise<Counts>;
  react: (reaction: ReactionRecord, networkKey: string | null) => Promise<"saved" | "limited">;
  register: (
    contact: ContactRecord,
    meta: { consentVersion: string; networkKey: string | null },
  ) => Promise<"saved" | "limited">;
};

export async function handleInterestRequest(request: Request, injected?: InterestStore): Promise<Response> {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      return json({ ok: false, message: "Método no permitido." }, 405);
    }

    const store = injected ?? storeFromEnv();

    if (request.method === "GET") {
      if (!store) return unavailable();
      return json({ ok: true, counts: await store.counts() }, 200);
    }

    if (!originAllowed(request)) return json({ ok: false, message: "No pudimos aceptar la solicitud." }, 403);
    // Las vistas previas pueden apuntar a la base real: muestran el conteo, pero no escriben.
    if (!store || readEnv("VERCEL_ENV") === "preview") return unavailable();

    const body = await readJson(request);
    if (!body.ok) return json({ ok: false, message: body.message }, body.status);

    const input = parseInterest(body.value);
    if (!input) {
      return json({ ok: false, message: "Revisa los datos. Falta un campo o alguno no tiene el formato esperado." }, 400);
    }

    const networkKey = networkKeyFor(request);

    if (input.action === "react") {
      if ((await store.react(input, networkKey)) === "limited") {
        return json({ ok: false, message: "Recibimos muchas reacciones desde esta conexión. Inténtalo mañana." }, 429);
      }
      return json({ ok: true, counts: await store.counts() }, 200);
    }

    if (input.companyWebsite.trim() !== "") return json({ ok: true }, 200);
    if ((await store.register(input, { consentVersion: interestConsentVersion, networkKey })) === "limited") {
      return json({ ok: false, message: "Ya recibimos varias solicitudes tuyas. Inténtalo de nuevo en una hora." }, 429);
    }
    return json({ ok: true }, 201);
  } catch (error) {
    console.error("interest", error instanceof Error ? error.message : "error");
    return json({ ok: false, message: "No pudimos guardar tu respuesta. Inténtalo de nuevo en unos minutos." }, 502);
  }
}

export default { fetch: (request: Request) => handleInterestRequest(request) };

function unavailable(): Response {
  return json({ ok: false, message: "El registro no está disponible en este momento. No guardamos nada." }, 503);
}

/** Huella de la conexión para limitar abusos. La IP no se guarda y la huella se borra a los dos días. */
function networkKeyFor(request: Request): string | null {
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const secret = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!ip || !secret) return null;
  return createHmac("sha256", secret).update(`interest:${ip}`).digest("hex").slice(0, 32);
}

function storeFromEnv(): InterestStore | null {
  const url = readEnv("SUPABASE_URL");
  const serviceKey = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return null;

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  return {
    async counts() {
      const { data, error } = await supabase.rpc("mob_project_counts");
      if (error) throw new Error(`counts: ${error.code}`);
      const counts = emptyCounts();
      for (const row of data as { project: keyof Counts; kind: ReactionRecord["kind"]; total: number }[]) {
        if (counts[row.project]) counts[row.project][row.kind] = Number(row.total);
      }
      return counts;
    },
    async react(reaction, networkKey) {
      const { data, error } = await supabase.rpc("mob_set_reaction", {
        p_project: reaction.project,
        p_kind: reaction.kind,
        p_visitor: reaction.visitor,
        p_network: networkKey,
        p_active: reaction.active,
      });
      if (error) throw new Error(`react: ${error.code}`);
      return data === "rate_limited" ? "limited" : "saved";
    },
    async register(contact, meta) {
      const { data, error } = await supabase.rpc("mob_register_contact", {
        payload: {
          project: contact.project,
          kind: contact.kind,
          full_name: contact.fullName,
          email: contact.email,
          phone: contact.phone,
          participation: contact.participation ?? null,
          message: contact.message,
          consent_version: meta.consentVersion,
          network_key: meta.networkKey,
        },
      });
      if (error) throw new Error(`register: ${error.code}`);
      return data === "rate_limited" ? "limited" : "saved";
    },
  };
}
