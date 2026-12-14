// API tierce : POST /api/v1/ask (Bearer), documentation OpenAPI (/api/v1/openapi.json) et Scalar (/api/v1/docs).
// Sans état, JSON uniquement, aucun texte de question ni de réponse conservé. Voir README « API tierce ».
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createTokenRegistry } from "./api-tokens.js";
import { apiSystemPrompt, interpret, API_TOOLS, DEPTHS } from "./api-prompt.js";
import { rateLimited, budgetExceeded, countQuestion } from "./limits.js";
import { openapiSpec } from "./openapi.js";

// Plafond technique (et non la limite de 1000 caractères du chat) : seul un abus manifeste est refusé.
export const API_MAX_QUESTION_CHARS = Number(process.env.API_MAX_QUESTION_CHARS) || 100_000;
const FAIL_LIMIT = Number(process.env.API_FAIL_PER_MIN) || 20; // jetons invalides par minute et par IP
const apiHits = new Map(), failHits = new Map();

const fail = (res, http, code, message) => res.status(http).json({ status: "error", code, message });

// Scalar : le bundle autonome est servi par ce serveur (CSP stricte, aucun script externe).
const SCALAR_JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules/@scalar/api-reference/dist/browser/standalone.js");
const scalarFile = () => (fs.existsSync(SCALAR_JS) ? SCALAR_JS : null);

const DOCS_HTML = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>API Marie-Poule</title></head>
<body>
<script id="api-reference" data-url="/api/v1/openapi.json" data-configuration='{"withDefaultFonts":false,"defaultOpenAllTags":true,"telemetry":false,"showDeveloperTools":"never","agent":{"disabled":true},"mcp":{"disabled":true}}'></script>
<script src="/api/v1/docs/scalar.js"></script>
</body></html>`;
const DOCS_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'";

/** `chat` : générateur d'événements de src/chat.js (injecté pour les tests). */
export function createApiRouter({ chat, registry = createTokenRegistry(), systemFor = apiSystemPrompt, publicUrl = process.env.PUBLIC_URL || "/" } = {}) {
  const router = express.Router();

  // Documentation : publique (aucun secret), pas de jeton requis.
  router.get("/openapi.json", (req, res) => res.json(openapiSpec({ serverUrl: publicUrl, maxQuestionChars: API_MAX_QUESTION_CHARS })));
  router.get("/docs", (req, res) => res.set({ "Content-Security-Policy": DOCS_CSP, "Cache-Control": "no-cache" }).type("html").send(DOCS_HTML));
  router.get("/docs/scalar.js", (req, res) => {
    const f = scalarFile();
    if (!f) return fail(res, 404, "not_found", "Documentation indisponible.");
    res.set("Cache-Control", "public, max-age=86400").sendFile(f);
  });

  const authenticate = (req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
    const client = m ? registry.verify(m[1]) : null;
    if (!client) {
      if (rateLimited(`fail:${req.ip}`, FAIL_LIMIT, failHits)) return res.set("Retry-After", "60").status(429).json({ status: "error", code: "rate_limited", message: "Trop d'essais : patientez une minute." });
      return res.set("WWW-Authenticate", 'Bearer realm="marie-poule"').status(401).json({ status: "error", code: "unauthorized", message: "Jeton Bearer absent ou invalide." });
    }
    if (rateLimited(client.name, client.rpm, apiHits)) return res.set("Retry-After", "60").status(429).json({ status: "error", code: "rate_limited", message: "Trop de requêtes : patientez une minute." });
    req.apiClient = client;
    next();
  };

  router.post("/ask", authenticate, express.json({ limit: "512kb" }), async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question) return fail(res, 400, "invalid_request", "« question » est obligatoire (texte non vide).");
    if (question.length > API_MAX_QUESTION_CHARS) return fail(res, 400, "invalid_request", `« question » est trop longue (${API_MAX_QUESTION_CHARS} caractères maximum).`);
    const depth = body.depth === undefined ? "auto" : body.depth;
    if (!DEPTHS.includes(depth)) return fail(res, 400, "invalid_request", `« depth » doit valoir ${DEPTHS.map((d) => `"${d}"`).join(" ou ")}.`);
    if (budgetExceeded()) return fail(res, 503, "budget_exceeded", "Plafond de dépense quotidien atteint : réessayez demain.");

    const sources = new Set();
    let toolsUsed = 0, text = "", refused = false, failed = false;
    const usage = { input_tokens: 0, output_tokens: 0 };
    const onTool = (name, input, out) => {
      toolsUsed++;
      if (name === "lire_fiche" && out?.ok) sources.add(String(input?.chemin ?? "").trim().replace(/^`|`$/g, "").replace(/^context\//, ""));
    };
    const ctl = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ctl.abort(); });

    countQuestion();
    try {
      // connected:true = profil de modèle « membre » (celui de production) ; aucun contexte de personne n'est transmis.
      for await (const ev of chat([{ role: "user", content: question }], ctl.signal, { connected: true, system: systemFor(depth), tools: API_TOOLS[depth], onTool })) {
        if (ev.type === "delta") text += ev.text;
        else if (ev.type === "reset") text = "";
        else if (ev.type === "refused") refused = true;
        else if (ev.type === "usage") { usage.input_tokens += ev.input ?? 0; usage.output_tokens += ev.output ?? 0; }
        else if (ev.type === "error") failed = true;
      }
    } catch (e) {
      console.error("[api] erreur", e?.constructor?.name);
      failed = true;
    }
    if (ctl.signal.aborted) return; // le client a raccroché
    const result = refused ? { status: "refused", answer: null } : failed ? null : interpret(text);
    if (!result) return fail(res, 502, "upstream_error", "Le modèle n'a pas pu répondre.");
    res.json({ ...result, sources: [...sources], depth, usage: { ...usage, tools_used: toolsUsed } });
  });

  // Toute erreur ou route inconnue sort en JSON (jamais la page HTML par défaut d'Express).
  router.use((req, res) => fail(res, 404, "not_found", "Route inconnue."));
  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.too.large") return fail(res, 413, "payload_too_large", "Corps de requête trop volumineux.");
    if (err?.type === "entity.parse.failed" || err?.status === 400) return fail(res, 400, "invalid_request", "Corps JSON invalide.");
    console.error("[api] erreur interne", err?.constructor?.name);
    fail(res, 500, "internal_error", "Erreur interne.");
  });
  return router;
}
