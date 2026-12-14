// Contexte compact de l'API tierce, dérivé automatiquement de context/INDEX.md (rien à maintenir à la main) :
//  - socle réduit : les sections d'identité, tarifs, horaires, règles, gouvernance, chiffres et liens, sans les consignes de
//    conversation (ton, exemples, « points à confirmer » : ils restent dans les fiches) ;
//  - catalogue réduit : un chemin et « à charger quand… » par fiche (le résumé long est omis ; l'outil `chercher` complète).
// Le texte est identique d'un appel à l'autre (cache de prompt du fournisseur) et ne dépend que de INDEX.md.
import { indexText } from "./corpus.js";

// Sections `###` du socle gardées (préfixes) ; les autres sont ignorées.
const KEEP = ["Qui est le Poulailler", "Comment venir essayer", "Tarifs en vigueur", "Horaires et accès", "Règles essentielles", "Équipements et services", "Gouvernance en bref", "Chiffres clés récents", "Liens utiles"];

const sections = (md) => {
  const out = [];
  let cur = null;
  for (const line of md.split("\n")) {
    if (/^#{2,3} /.test(line)) { cur = { level: line.match(/^#+/)[0].length, title: line.replace(/^#+\s*/, ""), lines: [] }; out.push(cur); }
    else cur?.lines.push(line);
  }
  return out;
};

const plain = (s) => s.replace(/\*\*/g, "").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "$1 <$2>");

// Tableau « Liens utiles » : « libellé | [texte](url) » -> « libellé : url », une ligne par lien.
function liensCompacts(lines) {
  const out = [];
  for (const l of lines) {
    const cells = l.split("|").map((c) => c.trim()).filter(Boolean);
    if (cells.length < 2 || /^-+$/.test(cells[0])) continue;
    const url = cells[1].match(/\((https?:[^)\s]+)\)/)?.[1];
    if (url) out.push(`- ${cells[0]} : ${url}`);
  }
  return out;
}

// Catalogue : lignes « | `chemin` | résumé | à charger quand… | » -> « - chemin : à charger quand… ».
function catalogueCompact(lines) {
  const out = [];
  for (const l of lines) {
    const m = l.match(/^\|\s*`([^`]+)`\s*\|(.*)\|(.*)\|\s*$/);
    if (m) out.push(`- ${m[1]} : ${m[3].trim() || m[2].trim()}`);
  }
  return out;
}

let memo = null;
/** { base, avecCatalogue } : texte du socle seul, ou socle + catalogue (profondeur « auto »). */
export function apiContext(md = indexText()) {
  if (memo?.src === md) return memo.value;
  const secs = sections(md);
  const socle = secs
    .filter((s) => s.level === 3 && KEEP.some((k) => s.title.startsWith(k)))
    .map((s) => `## ${s.title}\n${(s.title.startsWith("Liens utiles") ? liensCompacts(s.lines) : plain(s.lines.join("\n")).trim().split("\n")).join("\n").trim()}`)
    .join("\n\n");
  const cat = catalogueCompact(secs.find((s) => s.level === 2 && s.title.startsWith("Catalogue"))?.lines ?? []);
  const catalogue = cat.length ? `# Fiches (à charger avec lire_fiche, chemin exact ; « à charger quand… »)\n${cat.join("\n")}` : "";
  const value = { base: `# Socle\n${socle}`, avecCatalogue: `# Socle\n${socle}${catalogue ? `\n\n${catalogue}` : ""}` };
  memo = { src: md, value };
  return value;
}
