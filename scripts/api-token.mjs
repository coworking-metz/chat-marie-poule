#!/usr/bin/env node
// Gestion des jetons de l'API tierce : npm run api-token -- create|list|rotate|revoke …
import { createClient, rotateClient, revokeClient, listClients, TOKENS_FILE } from "../src/api-tokens.js";

const [cmd, name, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const usage = () => {
  console.error(`Usage :
  npm run api-token -- create <nom> [--rpm 30]   crée un client et affiche son jeton (une seule fois)
  npm run api-token -- rotate <nom>              nouveau jeton, l'ancien cesse de fonctionner
  npm run api-token -- revoke <nom>              supprime le client (effet immédiat, sans redémarrage)
  npm run api-token -- list                      liste les clients (sans jetons)
Fichier : ${TOKENS_FILE}`);
  process.exit(2);
};
const show = (n, token) => {
  console.log(`Client « ${n} » — jeton (notez-le maintenant, il ne sera plus affiché) :\n\n  ${token}\n\nUsage : curl -H "Authorization: Bearer <jeton>" -H "Content-Type: application/json" -d '{"question":"…"}' <URL>/api/v1/ask`);
};
try {
  if (cmd === "create" && name) {
    const rpm = flag("--rpm");
    show(name, createClient(name, { rpm: rpm === undefined ? undefined : Number(rpm) }));
  } else if (cmd === "rotate" && name) show(name, rotateClient(name));
  else if (cmd === "revoke" && name) { revokeClient(name); console.log(`Client « ${name} » supprimé.`); }
  else if (cmd === "list") {
    const l = listClients();
    if (!l.length) console.log("Aucun client.");
    for (const c of l) console.log(`${c.name.padEnd(24)} créé le ${c.created?.slice(0, 10) ?? "?"}${c.rotated ? `, jeton renouvelé le ${c.rotated.slice(0, 10)}` : ""}${c.rpm ? `, ${c.rpm} req/min` : ""}`);
  } else usage();
} catch (e) {
  console.error(`Erreur : ${e.message}`);
  process.exit(1);
}
