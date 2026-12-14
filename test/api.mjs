// Tests hors ligne de l'API tierce (/api/v1) : jetons, contexte compact, prompt, route HTTP (modèle simulé), documentation,
// et passage du prompt/des outils restreints jusqu'au fournisseur (faux serveur OpenAI). Aucun coût, aucune clé.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { startFakeOpenAI } from "./fake-openai.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mp-api-"));
const corpus = path.join(tmp, "context");
fs.mkdirSync(path.join(corpus, "themes"), { recursive: true });
fs.writeFileSync(path.join(corpus, "INDEX.md"), `# Corpus factice
## Socle
### Qui est le Poulailler
- Association **Coworking Metz**, espace de coworking à Metz.
### Réponses rapides
- Texte de conversation à ne pas envoyer à l'API.
### Liens utiles
| Produit | Lien |
|---|---|
| Journée d'essai | [réserver](https://rejoindre.example.org/) |
## Catalogue des fiches
| chemin | résumé | à charger quand… |
|---|---|---|
| \`themes/tarifs.md\` | Longue description des tarifs. | prix, abonnement |
## Points à confirmer
- Contradiction inutile pour l'API.
## Consignes d'usage
Consignes de chat.
`);
fs.writeFileSync(path.join(corpus, "themes", "tarifs.md"), "---\ntitre: Tarifs\n---\nAbonnement 80 €.\n");
const fake = await startFakeOpenAI();
Object.assign(process.env, {
  CORPUS_DIR: corpus, SPEND_FILE: path.join(tmp, "spend.json"), API_FAIL_PER_MIN: "5",
  PROVIDER: "openai-compatible", MODEL: "faux-modele", LLM_BASE_URL: fake.url, LLM_API_KEY: "cle-de-test", LLM_IDLE_TIMEOUT_MS: "400", DAILY_BUDGET_USD: "5",
});
const T = await import("../src/api-tokens.js");
const { apiContext } = await import("../src/api-context.js");
const { apiSystemPrompt, interpret, API_TOOLS } = await import("../src/api-prompt.js");
const { createApiRouter } = await import("../src/api.js");
const { openapiSpec } = await import("../src/openapi.js");
const { addUsage } = await import("../src/limits.js");
const { chat } = await import("../src/chat.js");

// ---- Jetons ----
const file = path.join(tmp, "data", "api-tokens.json");
const registry = T.createTokenRegistry(file);
assert.equal(registry.verify("mp_nexistepas_nexistepas"), null, "fichier absent : aucun client");
const tok = T.createClient("compta", { file });
assert.ok(tok.startsWith("mp_") && tok.length >= 40);
assert.equal(fs.statSync(file).mode & 0o777, 0o600, "fichier de jetons en 0600");
assert.ok(!fs.readFileSync(file, "utf8").includes(tok), "le jeton en clair n'est jamais stocké");
assert.deepEqual(registry.verify(tok), { name: "compta", rpm: T.DEFAULT_RPM }, "le registre voit le nouveau client sans redémarrage");
assert.equal(registry.verify(`${tok}x`), null);
assert.throws(() => T.createClient("compta", { file }), /existe déjà/);
assert.throws(() => T.createClient("Mauvais nom!", { file }), /Nom invalide/);
assert.throws(() => T.createClient("x", { file, rpm: 0 }), /rpm/);
const tok2 = T.createClient("site-web", { file, rpm: 5 });
assert.equal(registry.verify(tok2).rpm, 5);
assert.deepEqual(T.listClients({ file }).map((c) => c.name), ["compta", "site-web"]);
assert.ok(T.listClients({ file }).every((c) => !("hash" in c)), "list n'expose pas les hash");
const tok3 = T.rotateClient("compta", { file });
assert.equal(registry.verify(tok), null, "l'ancien jeton cesse de fonctionner");
assert.equal(registry.verify(tok3).name, "compta");
T.revokeClient("site-web", { file });
assert.equal(registry.verify(tok2), null);
assert.throws(() => T.revokeClient("site-web", { file }), /inconnu/);

// ---- Contexte compact et prompt ----
const ctx = apiContext();
assert.ok(ctx.base.includes("Coworking Metz") && ctx.base.includes("Journée d'essai : https://rejoindre.example.org/"));
assert.ok(!ctx.base.includes("themes/tarifs.md") && !ctx.base.includes("à ne pas envoyer") && !ctx.base.includes("Contradiction inutile") && !ctx.base.includes("**"));
assert.ok(ctx.avecCatalogue.includes("- themes/tarifs.md : prix, abonnement") && !ctx.avecCatalogue.includes("Longue description"));
const pa = apiSystemPrompt("auto", "2026-12-14"), pb = apiSystemPrompt("base", "2026-12-14");
assert.ok(pa.includes("themes/tarifs.md") && pa.includes("lire_fiche") && pa.endsWith("Date du jour : 2026-12-14."));
assert.ok(!pb.includes("themes/tarifs.md") && pb.includes("aucun outil") && !pb.includes("lire_fiche"));
assert.ok(pb.length < pa.length && !pa.includes("Marie-Poule"), "pas de persona ni de consignes de chat");
assert.deepEqual(interpret("  Coworking Metz \n"), { status: "ok", answer: "Coworking Metz" });
assert.deepEqual(interpret("[[INTROUVABLE]]"), { status: "not_found", answer: null });
assert.deepEqual(interpret("[[HORS_SUJET]]"), { status: "out_of_scope", answer: null });
assert.deepEqual(interpret("[[REFUS]]"), { status: "refused", answer: null });
assert.equal(interpret("  "), null);

// ---- Route HTTP (modèle simulé) ----
const seen = [];
async function* fakeChat(history, signal, opts) {
  const q = history[0].content;
  seen.push({ q, opts, n: history.length });
  if (q === "NOM") { yield { type: "delta", text: "Coworking Metz" }; yield { type: "usage", input: 120, output: 4, usd: 0 }; yield { type: "done" }; return; }
  if (q === "FICHE") {
    yield { type: "delta", text: "Narration avant outil." }; yield { type: "reset" };
    opts.onTool("lire_fiche", { chemin: "`context/themes/tarifs.md`" }, { ok: true });
    opts.onTool("lire_fiche", { chemin: "themes/absente.md" }, { ok: false });
    yield { type: "usage", input: 500, output: 10, usd: 0 }; yield { type: "usage", input: 700, output: 12, usd: 0 };
    yield { type: "delta", text: "80 €" }; yield { type: "done" }; return;
  }
  if (q === "INCONNU") { yield { type: "delta", text: "[[INTROUVABLE]]" }; yield { type: "done" }; return; }
  if (q === "HORS") { yield { type: "delta", text: "[[HORS_SUJET]]" }; yield { type: "done" }; return; }
  if (q === "FILTRE") { yield { type: "refused", text: "refus" }; yield { type: "done" }; return; }
  if (q === "PANNE") { yield { type: "error", text: "secret-detail" }; return; }
  if (q === "VIDE") { yield { type: "done" }; return; }
  if (q === "EXCEPTION") throw new Error("boum");
  yield { type: "delta", text: "ok" }; yield { type: "done" };
}
const app = express();
app.use("/api/v1", createApiRouter({ chat: fakeChat, registry, publicUrl: "https://exemple.test" }));
const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const BASE = `http://127.0.0.1:${srv.address().port}/api/v1`;
const post = (body, token = tok3, extra = {}) => fetch(`${BASE}/ask`, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }, body: typeof body === "string" ? body : JSON.stringify(body) });
const json = async (r) => ({ http: r.status, ct: r.headers.get("content-type"), body: await r.json(), headers: r.headers });

try {
  // réponse directe, profondeur par défaut = auto
  let r = await json(await post({ question: "NOM" }));
  assert.equal(r.http, 200); assert.match(r.ct, /application\/json/);
  assert.deepEqual(r.body, { status: "ok", answer: "Coworking Metz", sources: [], depth: "auto", usage: { input_tokens: 120, output_tokens: 4, tools_used: 0 } });
  const s = seen.at(-1);
  assert.equal(s.n, 1, "sans état : un seul message");
  assert.equal(s.opts.connected, true); assert.deepEqual(s.opts.tools, API_TOOLS.auto);
  assert.ok(s.opts.system.includes("themes/tarifs.md") && !s.opts.memberTools && !s.opts.memberBlock, "aucun contexte de personne");
  // depth base : aucun outil, socle seul
  r = await json(await post({ question: "NOM", depth: "base" }));
  assert.equal(r.body.depth, "base"); assert.deepEqual(seen.at(-1).opts.tools, []); assert.ok(!seen.at(-1).opts.system.includes("themes/tarifs.md"));
  // sources, usage cumulé, reset du texte de narration
  r = await json(await post({ question: "FICHE" }));
  assert.deepEqual(r.body, { status: "ok", answer: "80 €", sources: ["themes/tarifs.md"], depth: "auto", usage: { input_tokens: 1200, output_tokens: 22, tools_used: 2 } });
  // statuts sans réponse (HTTP 200, answer null)
  for (const [q, st] of [["INCONNU", "not_found"], ["HORS", "out_of_scope"], ["FILTRE", "refused"]]) {
    r = await json(await post({ question: q })); assert.equal(r.http, 200); assert.equal(r.body.status, st); assert.equal(r.body.answer, null);
  }
  // pannes du modèle : 502 sans fuite de détail
  for (const q of ["PANNE", "VIDE", "EXCEPTION"]) {
    r = await json(await post({ question: q })); assert.equal(r.http, 502, q); assert.equal(r.body.code, "upstream_error"); assert.ok(!JSON.stringify(r.body).includes("secret-detail") && !JSON.stringify(r.body).includes("boum"));
  }
  // validation
  const bad = async (body, code, http = 400, token) => { const x = await json(await post(body, token)); assert.equal(x.http, http, JSON.stringify(body)); assert.equal(x.body.status, "error"); assert.equal(x.body.code, code); return x; };
  await bad({}, "invalid_request"); await bad({ question: "  " }, "invalid_request"); await bad({ question: 42 }, "invalid_request");
  r = await json(await post({ question: "x".repeat(5000) })); assert.equal(r.http, 200, "pas de limite à 1000 caractères dans l'API");
  await bad({ question: "x".repeat(100_001) }, "invalid_request"); await bad({ question: "a", depth: "profond" }, "invalid_request");
  await bad("pas du json{", "invalid_request"); await bad([], "invalid_request");
  await bad({ question: "x".repeat(600_000) }, "payload_too_large", 413);
  // authentification
  await bad({ question: "NOM" }, "unauthorized", 401, null);
  r = await bad({ question: "NOM" }, "unauthorized", 401, "mp_faux_jeton_faux_jeton_faux");
  assert.match(r.headers.get("www-authenticate"), /^Bearer/);
  const noScheme = await json(await post({ question: "NOM" }, null, { Authorization: tok3 })); assert.equal(noScheme.http, 401);
  assert.ok(!seen.some((x) => x.q === "NOM" && false)); // (appels refusés : le modèle n'est jamais joint, vérifié ci-dessous)
  const before = seen.length; await post({ question: "NOM" }, "mp_faux_jeton_faux_jeton_faux"); assert.equal(seen.length, before, "jeton invalide : aucun appel au modèle");
  // route inconnue et méthode : toujours du JSON
  r = await json(await fetch(`${BASE}/nimporte`)); assert.equal(r.http, 404); assert.equal(r.body.code, "not_found");
  r = await json(await fetch(`${BASE}/ask`)); assert.equal(r.http, 404, "GET /ask n'existe pas");
  // limite par jeton (rpm du client) : 5 req/min pour site-web
  const tok4 = T.createClient("limite", { file, rpm: 3 });
  const codes = []; for (let i = 0; i < 4; i++) codes.push((await post({ question: "NOM" }, tok4)).status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
  r = await json(await post({ question: "NOM" }, tok4)); assert.equal(r.body.code, "rate_limited"); assert.equal(r.headers.get("retry-after"), "60");
  assert.equal((await post({ question: "NOM" })).status, 200, "les autres clients ne sont pas touchés");
  // jetons invalides répétés : limite par IP (API_FAIL_PER_MIN=5), puis le bon jeton reste accepté
  // (les essais précédents en ont déjà consommé plusieurs)
  let last; for (let i = 0; i < 8; i++) last = (await post({ question: "NOM" }, "mp_mauvais_mauvais_mauvais_x")).status;
  assert.equal(last, 429, "rafale de mauvais jetons : 429");
  assert.equal((await post({ question: "NOM" })).status, 200, "un jeton valide n'est pas bloqué par les échecs");

  // ---- Documentation ----
  r = await json(await fetch(`${BASE}/openapi.json`));
  assert.equal(r.http, 200); assert.equal(r.body.openapi, "3.1.0");
  assert.equal(r.body.servers[0].url, "https://exemple.test");
  assert.deepEqual(Object.keys(r.body.paths), ["/api/v1/ask"]);
  const st = r.body.components.schemas.AskResponse.properties.status.enum;
  assert.deepEqual(st, ["ok", "not_found", "out_of_scope", "refused"]);
  assert.deepEqual(r.body.components.schemas.AskRequest.properties.depth.enum, ["auto", "base"]);
  assert.equal(openapiSpec().components.schemas.AskRequest.properties.question.maxLength, 100000);
  const docs = await fetch(`${BASE}/docs`);
  assert.equal(docs.status, 200); const html = await docs.text();
  assert.ok(html.includes("/api/v1/openapi.json") && html.includes("/api/v1/docs/scalar.js") && !/https?:\/\/cdn|jsdelivr/.test(html), "aucun script externe");
  assert.match(docs.headers.get("content-security-policy"), /script-src 'self'/);
  const js = await fetch(`${BASE}/docs/scalar.js`);
  assert.equal(js.status, 200); assert.match(js.headers.get("content-type"), /javascript/); assert.ok((await js.arrayBuffer()).byteLength > 100_000);
  assert.equal((await fetch(`${BASE}/docs`, { headers: {} })).status, 200, "docs sans jeton");

  // ---- Budget global ----
  addUsage({ input_tokens: 10_000_000 }, { input: 100, output: 0 });
  r = await json(await post({ question: "NOM" })); assert.equal(r.http, 503); assert.equal(r.body.code, "budget_exceeded");
} finally { srv.closeAllConnections?.(); srv.close(); }

// ---- Jusqu'au fournisseur (faux serveur OpenAI) : prompt dédié, outils restreints, observation ----
const run = async (scenario, opts) => {
  const evs = []; const calls = [];
  for await (const ev of chat([{ role: "user", content: `SCENARIO:${scenario}` }], undefined, { connected: true, ...opts, onTool: (n, i, o) => calls.push([n, o.ok, o.texte]) })) evs.push(ev);
  return { evs, calls, req: fake.requests.at(-1).payload, text: evs.filter((e) => e.type === "delta").map((e) => e.text).join("") };
};
try {
  let x = await run("texte", { system: "PROMPT API", tools: [] });
  assert.equal(x.req.messages[0].content, "PROMPT API", "le prompt de l'API remplace celui de Marie-Poule");
  assert.ok(!("tools" in x.req) && !("tool_choice" in x.req), "depth base : ni outils ni tool_choice");
  x = await run("texte", { system: "PROMPT API", tools: API_TOOLS.auto });
  assert.deepEqual(x.req.tools.map((t) => t.function.name), ["lire_fiche", "chercher", "presence_en_direct"]); assert.equal(x.req.tool_choice, "auto");
  x = await run("texte", { system: "S", tools: ["chercher"] });
  assert.deepEqual(x.req.tools.map((t) => t.function.name), ["chercher"], "restriction par nom");
  x = await run("outil", { system: "S", tools: API_TOOLS.auto });
  assert.deepEqual(x.calls.map((c) => [c[0], c[1]]), [["chercher", true]], "onTool voit l'appel"); assert.ok(x.text.includes("Réponse après outil"));
  // un modèle qui appelle un outil non déclaré (injection, hallucination) est refusé, même si l'outil existe
  x = await run("outil", { system: "S", tools: [] });
  assert.deepEqual(x.calls.map((c) => [c[0], c[1], c[2]]), [["chercher", false, "Outil non disponible."]]);
  x = await run("presence", { system: "S", tools: ["lire_fiche"] });
  assert.equal(x.calls[0][1], false, "presence_en_direct non autorisé");
  // sans options (chat Marie-Poule) : comportement inchangé
  x = await run("texte", {});
  assert.ok(x.req.messages[0].content.includes("Marie-Poule") && x.req.tools.length === 3);
} finally { await fake.close(); }
console.log("api : tous les tests passent");
