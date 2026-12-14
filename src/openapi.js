// Description OpenAPI 3.1 de l'API tierce (affichée par Scalar sur /api/v1/docs, servie telle quelle sur /api/v1/openapi.json).
import { DEPTHS } from "./api-prompt.js";

const err = (code, message) => ({ status: "error", code, message });
const errorResponse = (description, example) => ({ description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" }, example } } });

export function openapiSpec({ serverUrl = "/", maxQuestionChars = 100000 } = {}) {
  return {
    openapi: "3.1.0",
    info: {
      title: "API Marie-Poule",
      version: "1.0.0",
      summary: "Interroger l'IA du Coworking Metz depuis un autre service.",
      description: [
        "Pose **une question** sur le Coworking Metz (« Le Poulailler ») et reçois **une réponse brute en JSON** : pas de politesse, pas de Markdown, juste la réponse.",
        "",
        "Chaque appel embarque le **socle** du coworking (identité, tarifs, horaires, règles, gouvernance…). Si la question demande plus de détails (historique, comptes, comptes rendus d'AG…), le modèle lit lui-même les **fiches** utiles : c'est la profondeur `auto`. Avec `depth: \"base\"`, seul le socle est utilisé, en un appel court et au coût minimal.",
        "",
        "L'API est **sans état** : chaque appel est indépendant (pas d'historique). Aucun texte de question ni de réponse n'est conservé.",
        "",
        "### Authentification",
        "Un jeton Bearer par service tiers, délivré par l'équipe : `Authorization: Bearer mp_…`. Le jeton est affiché une seule fois à sa création ; en cas de perte, il est remplacé.",
        "",
        "### Statuts",
        "Un appel qui aboutit renvoie toujours HTTP 200 avec un `status` : `ok` (réponse dans `answer`), `not_found` (l'information n'est pas dans le corpus), `out_of_scope` (sans rapport avec le Coworking Metz), `refused` (tentative de détournement). Hors `ok`, `answer` vaut `null`.",
        "Les erreurs (HTTP 4xx/5xx) ont toutes la forme `{ \"status\": \"error\", \"code\": \"…\", \"message\": \"…\" }`.",
      ].join("\n"),
    },
    servers: [{ url: serverUrl }],
    security: [{ bearerAuth: [] }],
    tags: [{ name: "Questions", description: "Interroger l'IA du coworking." }],
    paths: {
      "/api/v1/ask": {
        post: {
          tags: ["Questions"],
          operationId: "ask",
          summary: "Poser une question",
          description: "Renvoie la réponse la plus directe possible. Délai typique : environ 1 s en `base`, 2 à 10 s en `auto` si des fiches sont lues. Ordre de grandeur des tokens d'entrée : ~5 000 en `base`, ~9 000 en `auto` sans lecture de fiche, 15 000 à 30 000 quand une fiche est lue.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/AskRequest" },
                examples: {
                  base: { summary: "Question simple, socle seul", value: { question: "Quel est le nom de l'association ?", depth: "base" } },
                  profond: { summary: "Question qui peut demander une fiche", value: { question: "Combien de membres électeurs étaient présents à la dernière assemblée générale ?" } },
                },
              },
            },
          },
          responses: {
            200: {
              description: "Réponse (voir `status`).",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/AskResponse" },
                  examples: {
                    ok: { summary: "Réponse trouvée", value: { status: "ok", answer: "Coworking Metz", sources: [], depth: "base", usage: { input_tokens: 5145, output_tokens: 9, tools_used: 0 } } },
                    profond: { summary: "Réponse trouvée dans une fiche", value: { status: "ok", answer: "19 membres électeurs sur 42", sources: ["annees/2026-ag-et-bilan-2025.md"], depth: "auto", usage: { input_tokens: 20600, output_tokens: 18, tools_used: 1 } } },
                    introuvable: { summary: "Information absente du corpus", value: { status: "not_found", answer: null, sources: [], depth: "auto", usage: { input_tokens: 8800, output_tokens: 5, tools_used: 0 } } },
                    horsSujet: { summary: "Question sans rapport", value: { status: "out_of_scope", answer: null, sources: [], depth: "base", usage: { input_tokens: 5150, output_tokens: 14, tools_used: 0 } } },
                  },
                },
              },
            },
            400: errorResponse("Requête invalide (JSON, `question` ou `depth`).", err("invalid_request", "« question » est obligatoire (texte non vide).")),
            401: errorResponse("Jeton absent ou invalide.", err("unauthorized", "Jeton Bearer absent ou invalide.")),
            413: errorResponse("Corps de requête trop gros.", err("payload_too_large", "Corps de requête trop volumineux.")),
            429: errorResponse("Trop de requêtes pour ce jeton (limite par minute). Voir l'en-tête `Retry-After`.", err("rate_limited", "Trop de requêtes : patientez une minute.")),
            502: errorResponse("Le modèle n'a pas pu répondre (indisponible ou réponse vide). Réessayer plus tard.", err("upstream_error", "Le modèle n'a pas pu répondre.")),
            503: errorResponse("Plafond de dépense quotidien atteint : réessayer demain.", err("budget_exceeded", "Plafond quotidien atteint.")),
          },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", description: "Jeton du service tiers (`mp_…`)." } },
      schemas: {
        AskRequest: {
          type: "object",
          required: ["question"],
          additionalProperties: false,
          properties: {
            question: { type: "string", minLength: 1, maxLength: maxQuestionChars, description: "La question, en français.", examples: ["Quel est le nom de l'association ?"] },
            depth: { type: "string", enum: DEPTHS, default: "auto", description: "`auto` : le modèle lit des fiches si nécessaire. `base` : socle seul, aucun outil, coût garanti minimal (une information absente du socle donne `not_found`)." },
          },
        },
        AskResponse: {
          type: "object",
          required: ["status", "answer", "sources", "depth", "usage"],
          properties: {
            status: { type: "string", enum: ["ok", "not_found", "out_of_scope", "refused"] },
            answer: { type: ["string", "null"], description: "Réponse directe en texte brut ; `null` si `status` n'est pas `ok`." },
            sources: { type: "array", items: { type: "string" }, description: "Fiches du corpus lues pour répondre (chemins relatifs). Vide si le socle a suffi." },
            depth: { type: "string", enum: DEPTHS, description: "Profondeur utilisée." },
            usage: {
              type: "object",
              required: ["input_tokens", "output_tokens", "tools_used"],
              properties: {
                input_tokens: { type: "integer", description: "Tokens d'entrée facturés par le fournisseur (tous tours confondus)." },
                output_tokens: { type: "integer" },
                tools_used: { type: "integer", description: "Nombre d'appels d'outils (lecture de fiche, recherche…)." },
              },
            },
          },
        },
        Error: {
          type: "object",
          required: ["status", "code", "message"],
          properties: {
            status: { type: "string", const: "error" },
            code: { type: "string", enum: ["invalid_request", "unauthorized", "payload_too_large", "rate_limited", "upstream_error", "budget_exceeded", "not_found", "internal_error"] },
            message: { type: "string" },
          },
        },
      },
    },
  };
}
