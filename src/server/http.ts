const maxBodyBytes = 16_384;
const productionOrigins = new Set(["https://mobileapp.cl", "https://www.mobileapp.cl"]);

export function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let requestOrigin = "";
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }
  return origin === requestOrigin || productionOrigins.has(origin);
}

export async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return { ok: false, status: 400, message: "No pudimos leer la solicitud." };
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
    return { ok: false, status: 413, message: "La solicitud es demasiado grande." };
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBodyBytes) {
    return { ok: false, status: 413, message: "La solicitud es demasiado grande." };
  }

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, message: "No pudimos leer la solicitud." };
  }
}

export function readEnv(name: string): string | undefined {
  const runtime = globalThis as { process?: { env?: Record<string, string | undefined> } };
  const value = runtime.process?.env?.[name];
  return value && value.trim() !== "" ? value : undefined;
}

export function json(body: { ok: boolean; message?: string; [key: string]: unknown }, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
