// Jetons Bearer des clients de l'API tierce (/api/v1). Seul le hash SHA-256 est conservé, dans data/api-tokens.json (0600) :
// { "clients": [ { "name", "hash", "created", "rpm"? } ] }. Le fichier est géré par `npm run api-token` ; le serveur le relit
// quand il change (création et révocation immédiates, sans redémarrage). Aucune donnée d'usage n'est enregistrée.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOKENS_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", process.env.API_TOKENS_FILE || "data/api-tokens.json");
export const DEFAULT_RPM = 30;
export const TOKEN_PREFIX = "mp_";
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

const sha256 = (s) => crypto.createHash("sha256").update(s).digest();

function read(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(d?.clients) ? d.clients.filter((c) => c && typeof c.name === "string" && /^[0-9a-f]{64}$/.test(c.hash)) : [];
  } catch (e) {
    if (e.code !== "ENOENT") console.error("[api] fichier de jetons illisible :", e?.constructor?.name);
    return [];
  }
}

function write(file, clients) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ clients }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file); // écriture atomique : le serveur ne lit jamais un fichier à moitié écrit
}

/** Registre en lecture pour le serveur : relit le fichier seulement si sa date de modification change. */
export function createTokenRegistry(file = TOKENS_FILE) {
  let mtime = -1, clients = [];
  const refresh = () => {
    let m = 0;
    try { m = fs.statSync(file).mtimeMs; } catch { m = 0; }
    if (m !== mtime) { mtime = m; clients = m ? read(file) : []; }
    return clients;
  };
  return {
    /** Renvoie { name, rpm } si le jeton est valide, sinon null. Comparaison en temps constant, sur tous les clients. */
    verify(token) {
      if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
      const h = sha256(token);
      let found = null;
      for (const c of refresh()) if (crypto.timingSafeEqual(h, Buffer.from(c.hash, "hex"))) found = c;
      return found ? { name: found.name, rpm: Number.isFinite(found.rpm) && found.rpm > 0 ? found.rpm : DEFAULT_RPM } : null;
    },
    count: () => refresh().length,
  };
}

const newToken = () => TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");

/** Crée un client ; renvoie le jeton en clair (à afficher une seule fois). */
export function createClient(name, { rpm, file = TOKENS_FILE } = {}) {
  if (!NAME_RE.test(name ?? "")) throw new Error("Nom invalide : 1 à 40 caractères (lettres, chiffres, - et _).");
  const clients = read(file);
  if (clients.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new Error(`Le client « ${name} » existe déjà (utilisez rotate pour changer son jeton).`);
  if (rpm !== undefined && !(Number.isInteger(rpm) && rpm > 0 && rpm <= 10000)) throw new Error("--rpm doit être un entier entre 1 et 10000.");
  const token = newToken();
  clients.push({ name, hash: sha256(token).toString("hex"), created: new Date().toISOString(), ...(rpm ? { rpm } : {}) });
  write(file, clients);
  return token;
}

/** Nouveau jeton pour un client existant (l'ancien cesse de fonctionner immédiatement). */
export function rotateClient(name, { file = TOKENS_FILE } = {}) {
  const clients = read(file);
  const c = clients.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!c) throw new Error(`Client inconnu : « ${name} ».`);
  const token = newToken();
  c.hash = sha256(token).toString("hex");
  c.rotated = new Date().toISOString();
  write(file, clients);
  return token;
}

export function revokeClient(name, { file = TOKENS_FILE } = {}) {
  const clients = read(file);
  const rest = clients.filter((x) => x.name.toLowerCase() !== String(name).toLowerCase());
  if (rest.length === clients.length) throw new Error(`Client inconnu : « ${name} ».`);
  write(file, rest);
}

/** Clients sans leur hash. */
export const listClients = ({ file = TOKENS_FILE } = {}) => read(file).map(({ hash, ...c }) => c);
