# Marie-Poule

Assistante IA du Coworking Metz (« Le Poulailler ») : elle répond aux questions sur l'association et l'espace à partir d'un corpus documentaire, pour des personnes dans un navigateur ou pour des services tiers.

## Language

**Corpus**:
L'ensemble des documents de `context/` que l'IA a le droit d'utiliser comme source de vérité.
_Avoid_: base de connaissances, docs

**Fiche**:
Un document du corpus consacré à un thème, une année ou une source web, chargé à la demande.
_Avoid_: page, article

**Socle**:
Les faits courants du Coworking (identité, tarifs, horaires, accès) toujours présents dans le contexte de l'IA, sans lire de fiche.
_Avoid_: contexte de base, résumé

**Catalogue**:
La liste des fiches avec une ligne de description chacune, qui permet à l'IA de choisir laquelle lire.
_Avoid_: sommaire, index

**Client API**:
Un service tiers autorisé à interroger l'IA par l'API, identifié par un nom et un jeton.
_Avoid_: utilisateur API, application cliente

**Jeton API**:
Le secret Bearer propre à un client API ; seul son hash est conservé côté serveur.
_Avoid_: clé, token d'accès (réservé au SSO des membres)

**Profondeur**:
Le choix, par appel API, entre répondre avec le seul socle (`base`) ou pouvoir lire des fiches (`auto`).
_Avoid_: mode, niveau
