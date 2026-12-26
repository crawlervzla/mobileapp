import { z } from "zod";

export const projects = [
  { slug: "acomprarya", name: "AComprarYa" },
  { slug: "docto", name: "DoctoHC" },
  { slug: "noachcenter", name: "Noachcenter" },
] as const;

export type ProjectSlug = (typeof projects)[number]["slug"];

export const reactionKinds = ["me_gusta", "interesado", "informacion"] as const;
export type ReactionKind = (typeof reactionKinds)[number];

export const participationOptions = [
  "Adquisición total",
  "Adquisición con cuotas",
  "Asociación por modelo",
  "Aún no lo sé",
] as const;

/** Versión del aviso de /privacidad/ que acepta quien deja sus datos. */
export const interestConsentVersion = "mobileapp-privacidad-2026-12-26";

export type Counts = Record<ProjectSlug, Record<ReactionKind, number>>;

export function emptyCounts(): Counts {
  return Object.fromEntries(
    projects.map(({ slug }) => [slug, { me_gusta: 0, interesado: 0, informacion: 0 }]),
  ) as Counts;
}

const slugs = projects.map(({ slug }) => slug) as [ProjectSlug, ...ProjectSlug[]];

const optionalText = (max: number) =>
  z.string().trim().max(max).optional().transform((value) => value || null);

const reactionSchema = z.object({
  action: z.literal("react"),
  project: z.enum(slugs),
  kind: z.enum(reactionKinds),
  visitor: z.string().uuid(),
  active: z.boolean(),
});

const contactSchema = z.object({
  action: z.literal("register"),
  project: z.enum(slugs),
  kind: z.enum(["interesado", "informacion"]),
  fullName: z.string().trim().min(2).max(120),
  email: z
    .union([z.literal(""), z.string().trim().email().max(160)])
    .optional()
    .transform((value) => value?.toLowerCase() || null),
  phone: z
    .union([z.literal(""), z.string().trim().max(40).regex(/^\+?[\d\s().-]{7,}$/)])
    .optional()
    .transform((value) => value || null),
  participation: z.enum(participationOptions).optional(),
  message: optionalText(2000),
  consent: z.literal(true),
  companyWebsite: z.string().optional().default(""),
});

const interestSchema = z
  .discriminatedUnion("action", [reactionSchema, contactSchema])
  .refine((value) => value.action !== "register" || value.email !== null || value.phone !== null);

export type InterestRequest = z.output<typeof interestSchema>;
export type ReactionRecord = z.output<typeof reactionSchema>;
export type ContactRecord = z.output<typeof contactSchema>;

export function parseInterest(input: unknown): InterestRequest | null {
  const parsed = interestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
