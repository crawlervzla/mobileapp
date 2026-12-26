import {
  participationOptions,
  parseInterest,
  projects,
  reactionKinds,
  type Counts,
  type ProjectSlug,
  type ReactionKind,
} from "./interest";

const kindInfo: Record<ReactionKind, { button: string; chart: string; icon: string }> = {
  me_gusta: {
    button: "Me gusta",
    chart: "Me gusta",
    icon: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20Z"/>',
  },
  interesado: {
    button: "Estoy interesado",
    chart: "Interesados",
    icon: '<path d="M4 20V5m0 1c5-3 8 3 14 0v8c-6 3-9-3-14 0"/>',
  },
  informacion: {
    button: "Más información",
    chart: "Quieren más información",
    icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5m0-8.2v.1"/>',
  },
};

const number = new Intl.NumberFormat("es-CL");
const visitorKey = "mobileapp.visitante";
const marksKey = "mobileapp.reacciones";

let counts: Counts | null = null;
const marks = new Set<string>(readMarks());
const pending = new Set<string>();

type ApiReply = { ok?: boolean; message?: string; counts?: Counts };

export function initReactions(): void {
  const groups = Array.from(document.querySelectorAll<HTMLElement>("[data-project-actions]"));
  const pulses = Array.from(document.querySelectorAll<HTMLElement>("[data-project-pulse]"));
  if (groups.length === 0 && pulses.length === 0) return;

  groups.forEach(buildActions);
  pulses.forEach(buildPulse);

  void call().then((reply) => {
    if (!reply.counts) {
      // Sin conteo no hay registro: se retiran los controles en vez de ofrecer algo que no guarda.
      groups.forEach((group) => group.remove());
      pulses.forEach((pulse) => pulse.remove());
      return;
    }
    counts = reply.counts;
    pulses.forEach((pulse) => (pulse.hidden = false));
    render();
  });
}

function buildActions(group: HTMLElement): void {
  const project = findProject(group.dataset.projectActions);
  if (!project) return;
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `Reacciona a ${project.name}`);
  for (const kind of reactionKinds) {
    const button = element("button", `reaction reaction--${kind}`);
    button.type = "button";
    button.dataset.project = project.slug;
    button.dataset.kind = kind;
    button.disabled = true;
    button.innerHTML = `${icon(kind)}<span>${kindInfo[kind].button}</span><b data-count></b>`;
    button.addEventListener("click", () => {
      if (kind === "me_gusta") void toggle(project.slug, kind, !marks.has(markId(project.slug, kind)));
      else openDialog(project.slug, kind);
    });
    group.append(button);
  }
  const status = element("p", "reaction-status");
  status.setAttribute("role", "status");
  group.append(status);
}

function buildPulse(pulse: HTMLElement): void {
  const grid = element("div", "pulse-grid");
  for (const kind of reactionKinds) {
    const panel = element("article", "pulse-panel");
    panel.innerHTML = `
      <h3>${icon(kind)}<span>${kindInfo[kind].chart}</span></h3>
      <p class="pulse-total" data-total="${kind}"></p>
      <ul>${projects
        .map(
          ({ slug, name }) => `<li data-row="${slug}:${kind}">
            <span class="pulse-name">${name}</span><span class="pulse-value"></span>
            <span class="pulse-bar" aria-hidden="true"><i></i></span></li>`,
        )
        .join("")}</ul>`;
    grid.append(panel);
  }
  pulse.querySelector("[data-pulse-chart]")?.append(grid);
}

function render(): void {
  if (!counts) return;
  const current = counts;

  document.querySelectorAll<HTMLButtonElement>(".reaction").forEach((button) => {
    const slug = button.dataset.project as ProjectSlug;
    const kind = button.dataset.kind as ReactionKind;
    const count = button.querySelector("[data-count]");
    if (count) count.textContent = number.format(current[slug][kind]);
    button.setAttribute("aria-pressed", String(marks.has(markId(slug, kind))));
    button.disabled = false;
  });

  // Las tres gráficas comparten escala para que las barras se puedan comparar entre sí.
  const max = Math.max(1, ...projects.flatMap(({ slug }) => reactionKinds.map((kind) => current[slug][kind])));
  let total = 0;
  for (const kind of reactionKinds) {
    const kindTotal = projects.reduce((sum, { slug }) => sum + current[slug][kind], 0);
    total += kindTotal;
    document.querySelectorAll(`[data-total="${kind}"]`).forEach((node) => (node.textContent = number.format(kindTotal)));
    for (const { slug } of projects) {
      const value = current[slug][kind];
      document.querySelectorAll<HTMLElement>(`[data-row="${slug}:${kind}"]`).forEach((row) => {
        row.querySelector(".pulse-value")!.textContent = number.format(value);
        row.querySelector<HTMLElement>("i")!.style.width = `${(value / max) * 100}%`;
      });
    }
  }
  document.querySelectorAll<HTMLElement>("[data-pulse-empty]").forEach((node) => (node.hidden = total > 0));
}

async function toggle(project: ProjectSlug, kind: ReactionKind, active: boolean): Promise<boolean> {
  const id = markId(project, kind);
  if (pending.has(id)) return false;
  pending.add(id);
  const reply = await call({ action: "react", project, kind, visitor: visitorId(), active });
  pending.delete(id);
  if (!reply.counts) {
    announce(project, reply.message ?? connectionError);
    return false;
  }
  counts = reply.counts;
  if (active) marks.add(id);
  else marks.delete(id);
  write(marksKey, JSON.stringify([...marks]));
  announce(project, "");
  render();
  return true;
}

function announce(project: ProjectSlug, message: string): void {
  document.querySelectorAll(`[data-project-actions="${project}"] .reaction-status`).forEach((node) => {
    node.textContent = message;
  });
}

function openDialog(slug: ProjectSlug, kind: "interesado" | "informacion"): void {
  const project = findProject(slug)!;
  const isInterest = kind === "interesado";
  const dialog = element("dialog", "interest-dialog");
  dialog.setAttribute("aria-labelledby", "interest-title");
  const field = isInterest
    ? `<label class="interest-field"><span>¿Cómo te gustaría participar?</span>
        <select name="participation">${participationOptions
          .map((option) => `<option${option === "Aún no lo sé" ? " selected" : ""}>${option}</option>`)
          .join("")}</select></label>`
    : `<label class="interest-field"><span>¿Qué te gustaría saber? <small>Opcional</small></span>
        <textarea name="message" rows="3" maxlength="2000"></textarea></label>`;

  dialog.innerHTML = `
    <button class="interest-close" type="button" aria-label="Cerrar">×</button>
    <h2 id="interest-title" tabindex="-1">${isInterest ? `Te interesa ${project.name}` : `Más información sobre ${project.name}`}</h2>
    <p class="interest-counted" role="status"></p>
    <form novalidate>
      <p class="interest-lede">${isInterest ? "Deja tus datos y conversamos sobre este proyecto." : "Déjanos tus datos y te enviamos la información del proyecto."}</p>
      <label class="interest-field"><span>Nombre</span><input name="fullName" autocomplete="name" required minlength="2" maxlength="120"></label>
      <div class="interest-pair">
        <label class="interest-field"><span>Correo</span><input name="email" type="email" autocomplete="email" maxlength="160"></label>
        <label class="interest-field"><span>WhatsApp</span><input name="phone" type="tel" autocomplete="tel" maxlength="40" placeholder="+56 9 1234 5678"></label>
      </div>
      <p class="interest-hint">Basta con uno de los dos.</p>
      ${field}
      <label class="hp-field" aria-hidden="true">Sitio web<input name="companyWebsite" tabindex="-1" autocomplete="off"></label>
      <label class="interest-consent"><input name="consent" type="checkbox" required>
        <span>Acepto que Mobileapp use estos datos para contactarme sobre este proyecto, según su <a href="${import.meta.env.BASE_URL}privacidad/" target="_blank">aviso de privacidad</a>.</span></label>
      <p class="interest-error" role="alert"></p>
      <button class="button" type="submit">${isInterest ? "Registrar mi interés" : "Pedir información"}</button>
    </form>
    <button class="interest-undo" type="button" hidden>Quitar mi reacción</button>`;

  const form = dialog.querySelector("form")!;
  const counted = dialog.querySelector(".interest-counted")!;
  const error = dialog.querySelector(".interest-error")!;
  const undo = dialog.querySelector<HTMLButtonElement>(".interest-undo")!;
  const submit = form.querySelector<HTMLButtonElement>("button[type='submit']")!;

  const showCounted = (): void => {
    counted.textContent = "Tu reacción ya está en el conteo.";
    undo.hidden = false;
  };

  if (marks.has(markId(slug, kind))) showCounted();
  else void toggle(slug, kind, true).then((saved) => saved && showCounted());

  undo.addEventListener("click", async () => {
    if (await toggle(slug, kind, false)) dialog.close();
  });
  dialog.querySelector(".interest-close")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());

  form.addEventListener("input", () => (error.textContent = ""));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const text = (name: string): string => String(data.get(name) ?? "").trim();
    const fail = (message: string, name: string): void => {
      error.textContent = message;
      form.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
    };
    error.textContent = "";
    if (text("fullName").length < 2) return fail("Escribe tu nombre.", "fullName");
    if (!text("email") && !text("phone")) return fail("Escribe tu correo o tu WhatsApp.", "email");
    if (!form.querySelector<HTMLInputElement>("[name='email']")!.validity.valid) {
      return fail("Revisa el correo.", "email");
    }
    if (data.get("consent") !== "on") return fail("Marca la casilla para que podamos contactarte.", "consent");

    const payload = {
      action: "register",
      project: slug,
      kind,
      fullName: text("fullName"),
      email: text("email"),
      phone: text("phone"),
      participation: isInterest ? text("participation") : undefined,
      message: text("message"),
      consent: true,
      companyWebsite: text("companyWebsite"),
    };
    if (!parseInterest(payload)) return fail("Revisa el correo y el número de WhatsApp.", text("phone") ? "phone" : "email");

    submit.disabled = true;
    const reply = await call(payload);
    submit.disabled = false;
    if (!reply.ok) {
      error.textContent = reply.message ?? connectionError;
      return;
    }
    form.remove();
    undo.hidden = true;
    counted.textContent = "";
    const title = dialog.querySelector<HTMLElement>("#interest-title")!;
    title.textContent = "Recibimos tus datos";
    counted.textContent = `Te contactaremos sobre ${project.name} por ${text("email") ? "correo" : "WhatsApp"}.`;
    title.focus();
  });

  document.body.append(dialog);
  dialog.showModal();
}

const connectionError = "No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.";

async function call(payload?: unknown): Promise<ApiReply> {
  try {
    const response = await fetch(
      "/api/interest",
      payload === undefined
        ? undefined
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
    );
    return (await response.json()) as ApiReply;
  } catch {
    return { ok: false, message: connectionError };
  }
}

function visitorId(): string {
  const saved = read(visitorKey);
  if (saved) return saved;
  const id = crypto.randomUUID();
  write(visitorKey, id);
  return id;
}

function readMarks(): string[] {
  try {
    const saved: unknown = JSON.parse(read(marksKey) ?? "[]");
    return Array.isArray(saved) ? saved.map(String) : [];
  } catch {
    return [];
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento local la reacción se guarda igual, solo no se recuerda en este navegador.
  }
}

function markId(project: ProjectSlug, kind: ReactionKind): string {
  return `${project}:${kind}`;
}

function findProject(slug: string | undefined): (typeof projects)[number] | undefined {
  return projects.find((project) => project.slug === slug);
}

function icon(kind: ReactionKind): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kindInfo[kind].icon}</svg>`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
