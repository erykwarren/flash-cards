# Améliorations de l'app de flashcards — design

Date : 2026-11-26

## Intention

L'utilisateur étudie surtout du vocabulaire inuktitut (avec syllabaire, glose, audio) à partir de Sheets parfois partagés entre plusieurs personnes. Dans son Sheet principal (17 onglets, ~230 lignes), **colonne A = français, colonne B = inuktitut**, puis Syllabaire, Notes, Audio. Le sens « normal » est donc français → inuktitut. Ce qu'il veut :

- voir sa progression pendant la session et un bilan à la fin ;
- retrouver un mot rapidement ;
- s'entraîner dans le sens difficile (retrouver le mot à partir de la traduction), avec une mémoire séparée ;
- revenir sur une carte qu'on vient de passer, et corriger une mauvaise note ;
- distinguer les mots qu'on sait par cœur de ceux où il faut réfléchir ;
- travailler côte à côte les mots qu'on confond (ivvit / iviit) ;
- noter ses propres trucs mnémotechniques ;
- taper la réponse au clavier.

## Objectifs / non-objectifs / anti-objectifs

**Objectifs** : les 9 morceaux ci-dessous, livrés un à la fois dans l'ordre indiqué.

**Non-objectifs** (décidés) :
- gestes de glisser : on garde les boutons, c'est moins mêlant ;
- lecture audio automatique ;
- écrire dans le Sheet (ni OAuth ni Apps Script) ; l'app reste en lecture seule sur le Sheet ;
- export/sauvegarde : **backlog**, pas dans ce lot (mais devient important : les trucs mnémo n'existent que dans le localStorage).

**Anti-objectifs** (ce qui serait un échec même si ça marche) :
- que des bonnes réponses dans le sens facile fassent croire que le sens difficile est maîtrisé ;
- que les trucs mnémo d'une personne apparaissent chez une autre qui partage le Sheet ;
- que la correction tapée soit tatillonne au point de compter faux ce qui est juste (accents, tirets, une seule des variantes).

## Contraintes

- App statique, sans build : Alpine + Tailwind via CDN, globals sur `window`, ordre des scripts fixe (voir CLAUDE.md).
- Le journal `ReviewEvent` reste la seule source de vérité ; la stabilité est recalculée à partir du journal.
- Les anciens événements (sans les nouveaux champs) doivent rester valides : absence de `direction` = sens normal, absence de `thinkMs` = pas de modulation par le temps.
- L'animation de retournement de 600 ms et l'état `flipping` restent couplés (CLAUDE.md).
- Tests : ajouter des assertions dans `js/verify.js` pour chaque logique pure (normalisation, distance, variantes, stabilité par direction, modulation par le temps) ; garder `node sim.js` vert.

## Approches considérées (niveau global)

1. **Tout faire d'un bloc** : rejeté, trop de morceaux qui se touchent (session, scheduler, stockage).
2. **Un morceau à la fois, dans l'ordre ci-dessous** (retenu) : chaque morceau est petit, testable et utilisable seul ; l'ordre fait d'abord les gains rapides, puis prépare la direction (qui touche le scheduler) avant les paires (qui en dépendent).

Choix propres à certains morceaux :
- **Stockage mnémo** : A (localStorage), B1 (OAuth, écrire dans le Sheet), B2 (Apps Script), C (A + bouton copier). **A retenu par l'utilisateur** : B ne marche pas quand plusieurs personnes partagent un Sheet (les trucs sont personnels), et l'OAuth avec écriture coûte cher.
- **Détection des paires** : A (colonne dans le Sheet), B (automatique), C (suggestion + confirmation). **B retenu par l'utilisateur.**

## Ordre et design de chaque morceau

### 1. Compteur en session + bilan de fin

- Barre au-dessus de la carte : `✓ 12 · ✗ 3 · 80 %`, mise à jour à chaque note (données déjà dans `reviewedCount`/`correctCount`).
- À la fin (bouton ou Échap), au lieu du toast : un écran **Bilan** avec le nombre de cartes, ✓, ✗, %, la durée, et la liste des mots ratés pendant la session (question → réponse, sens indiqué).
- Bouton **« Revoir les ratés »** : démarre une nouvelle session limitée à ces cartes, même sens et même mode. `session.start` accepte donc une liste de `cardIds` en plus des catégories.
  - *Décision* : cette session **se termine quand chaque carte a été réussie une fois**. Les cartes ratées repassent comme d'habitude (file des reprises, avec un délai réduit à la taille de la liste), puis un nouveau Bilan s'affiche.
  - *Décision* : pas de paires dans cette session ; on reste strictement sur la liste.
- Bouton « Retour à l'accueil ».
- *Décision du builder* : si on termine sans aucune réponse, retour direct à l'accueil, sans bilan.

### 2. Recherche

- Champ de recherche en haut de la liste des cartes (vue Statistiques).
- Correspondance sur la question, la réponse, les valeurs des extras et le truc mnémo.
- Insensible à la casse, aux accents et aux traits d'union. *Décision* : la recherche et les paires ignorent **toujours** les accents ; le réglage « ignorer les accents » ne touche que la correction tapée. Le normaliseur commun prend donc un paramètre.
- Filtrage pendant la frappe.

### 3. Reculer / annuler

- Bouton **« ← Précédente »** (et touche ←) pendant la session : réaffiche la carte précédente **côté réponse**, avec sa note mise en évidence.
- On peut reculer de plusieurs cartes (pile des cartes passées dans la session).
- Sur une carte revue, on peut **changer la note** : l'ancien `ReviewEvent` est **supprimé** et remplacé par le nouveau ; les compteurs de session, la file des reprises (`retryQueue`) et la liste des ratés sont ajustés.
- Pour revenir là où on était : bouton « Reprendre » / touche →. On retourne à la carte qui était affichée (on ne la retire pas).
- *Décision du builder* : la suppression dans le journal est une exception assumée au principe « append-only », limitée aux événements de la session en cours. L'alternative (événement d'annulation) complique tous les calculs pour rien.

### 4. Temps de réponse (sait par cœur vs doit réfléchir)

- Nouveau champ `thinkMs` sur `ReviewEvent` : le temps entre l'apparition de la question et le **retournement** (ou la validation en mode tapé), donc le temps de réflexion. `durationMs` reste tel quel.
- Le scheduler module le multiplicateur de succès selon `thinkMs` :
  - rapide (≤ 3 s) : `successMultiplier × fastBonus` (défaut 1,3) ;
  - lent (≥ 10 s) : `successMultiplier × slowPenalty` (défaut 0,7) ; le résultat ne descend jamais sous 1 (une bonne réponse ne fait jamais baisser la stabilité) ;
  - entre les deux, ou `thinkMs` absent : inchangé.
- Seuils et facteurs réglables dans Réglages.
- Stats d'une carte : temps de réflexion moyen et dernier temps ; dans la liste, une petite marque « ⚡ » pour les cartes sues rapidement les 3 dernières fois.
- *Décision du builder* : en mode tapé, le temps de frappe gonfle `thinkMs`. On mesure jusqu'à la **première frappe** plutôt que jusqu'à la validation.

### 5. Inversion des cartes (sens)

- Nouveau champ `direction: 'forward' | 'reverse'` sur `ReviewEvent` (absent = `forward`).
- **Mémoire séparée** : `getCardStats(cardId, direction)` et `calculateStability` filtrent par direction ; le picker et la session travaillent dans le sens choisi. Une carte jamais vue en inversé est « nouvelle » en inversé, même si elle est connue en sens normal.
- **Affichage en inversé** (« on affiche tout », sans donner la réponse). Le syllabaire, la glose et l'audio décrivent la colonne B ; ils suivent donc la colonne B :
  - sens normal (inchangé) : question = A ; réponse = B + syllabaire + glose + audio + notes/exemple/image/autres ;
  - inversé : question = B + syllabaire + glose + audio (bouton 🔊 actif côté question) ; réponse = A + notes/exemple/image/autres.
- **Choix du mode** dans la fenêtre de début de session : `Sens : normal / inversé` (et `Réponse : retourner / taper`, voir §8). Retenu par deck (`lastDirection`, `lastInputMode`), comme `lastCategories`. La fenêtre s'affiche désormais même pour un deck à une seule catégorie (la liste des catégories est alors masquée).
- Stats : la liste des cartes montre le % pour chaque sens (`→ 80 % · ← 40 %`) ; la fiche d'une carte montre les deux sens.

### 6. Indicateur « à revoir » sur l'accueil

- Sur chaque deck : nombre de cartes déjà vues dont le rappel prévu `R` est sous 0,7, pour chaque sens (`À revoir : → 12 · ← 5`), et le nombre de nouvelles cartes.
- *Décision du builder* : seuil fixe de 0,7, réglable plus tard si besoin.

### 7. Mots qui se ressemblent (paires)

- **Détection automatique** sur la **colonne B** (le mot inuktitut, peu importe le sens de la session), normalisée (minuscules, sans accents, sans traits d'union) : deux mots forment une paire s'ils sont à une distance de **Damerau-Levenshtein = 1** (lettre doublée ou dédoublée, ajoutée, enlevée, changée, ou deux lettres voisines inversées).
- Seulement les mots de **4 lettres ou plus**.
- On cherche dans **tout le deck** (toutes catégories) : le partenaire peut venir d'un onglet non sélectionné.
- Plusieurs voisins : on montre une paire, avec le voisin au `R` le plus bas dans le sens courant.
- **Quand** : chaque fois que le picker choisit une carte qui a un voisin, on montre la paire, **si le partenaire est admissible** : pas dans la file des reprises en attente, pas la carte qu'on vient de répondre, et ne dépassant pas la limite de nouvelles cartes (un partenaire nouveau compte dans `newCardsPerSession`). Sinon, la carte est montrée seule. *(Décision : les règles de session ont priorité sur les paires.)*
- Mesure sur le vrai Sheet (232 cartes) : 11 paires, 22 mots. Exemples : ivvili/ivvilu, unali/unalu, uvangali/uvangalu, innali/innalu (-li « et toi ? » vs -lu « aussi »), aivuq/aiviq, niri/niqi, aippaq/appaq, naaq/nasaq, Jaaji/Jaani, Luusi/Suusi. C'est raisonnable, ça ne couvre pas tout le deck. Interrupteur **« Grouper les mots qui se ressemblent »** dans Réglages (activé par défaut).
- **Affichage** : les deux questions côte à côte ; au retournement, les deux réponses côte à côte, chacune avec **ses propres boutons ✗/✓**. Chaque mot reçoit son propre `ReviewEvent`. On passe à la suite quand les deux sont notés.
- Le compteur de session compte 2 réponses ; « reculer » revient sur la paire entière ; la file des reprises et `seenCardIds` traitent chaque mot séparément.
- Les deux sens utilisent les mêmes paires (calculées sur B) : en sens normal, deux questions en français dont les réponses se ressemblent ; en inversé, les deux mots inuktituts côte à côte. En mode tapé : deux champs.
- Pour comparer, on prend la **première variante** de B (voir §8), sans le contenu des parenthèses.
- Voisins calculés une fois au début de la session (O(n²) acceptable pour quelques centaines de cartes).

### 8. Taper la réponse

- Mode choisi dans la fenêtre de début de session (§5). Le même sens partage la même mémoire, qu'on tape ou qu'on retourne.
- Sens normal : on tape l'inuktitut (colonne B, alphabet latin) ; inversé : on tape le français (colonne A).
- **Correction indulgente**, sur les deux côtés :
  - on ignore la casse, les accents (option dans Réglages, activée par défaut), la ponctuation, les **traits d'union** et les espaces en trop ;
  - **parenthèses optionnelles**, contenu compris : « nani(i) » accepte « nani » et « nanii » ; « qimmiq (< qingmiq) » et « fille (daughter) » acceptent « qimmiq » et « fille » ;
  - **variantes : une seule suffit**. Formats vus dans le Sheet : retour à la ligne dans la cellule, « ou » (« uigui ou uiguiq »), « / » entouré d'espaces (« homme / mâle »), `;`. On découpe sur ces séparateurs ;
  - « / » **collé** = alternative au niveau du mot : « Il/elle va » accepte « il va » et « elle va » ;
  - en français, on ignore les articles du début (le, la, les, l', un, une, des) : « la ou les familles » accepte « familles » ;
  - ce qui reste ambigu (p. ex. « Baie d'Hudson : bébé animal; Baie d'Ungava : enfant humain ou animal ») est rattrapé par le bouton « J'avais raison ».
  - Cas de test dans `verify.js` tirés du vrai Sheet : uigui/uiguiq, nani(i), qimmiq (< qingmiq), ijauti-ik, -li, Il/elle va, homme / mâle, la ou les familles.
- Après validation : la carte se retourne, la réponse tapée apparaît avec les différences surlignées ; ✓ ou ✗ est noté automatiquement, avec un bouton **« J'avais raison »** (ou « En fait, non ») pour inverser la note (même mécanisme que §3).
- Clavier : Entrée valide ; les raccourcis Espace/X/Échap sont désactivés quand le champ a le focus (Échap enlève le focus).

### 9. Truc mnémotechnique

- Stocké dans le localStorage (`flashcards_mnemonics`), **personnel**, jamais dans le Sheet.
- Rattaché à `deckId + colonne A normalisée` (le français, quel que soit le sens de la session), et non à l'ID de carte, pour survivre aux corrections de l'inuktitut dans le Sheet. Le Sheet actuel n'a aucun doublon en colonne A. *Décision* : si deux cartes d'un même deck ont la même colonne A, la clé devient `A + B` pour ces cartes-là.
- Affiché sur la face réponse, dans les deux sens (en inversé, uniquement côté réponse, pour ne pas donner la réponse) ; bouton ✏️ pour ajouter ou modifier, sans quitter la session. Aussi visible et modifiable dans la fiche de la carte.
- Inclus dans la recherche (§2).
- *Décision du builder* : supprimer le texte supprime le truc.

## Livraison

*Décision* : chaque morceau est un commit (ou une petite série de commits) vérifié par `verify.html` et `node sim.js`, puis poussé sur `main` (donc déployé) **avec l'accord de l'utilisateur**. Chaque morceau est complet en soi : l'inversion (§5) est livrée avec sa fenêtre de choix du mode.

## Laissé au builder

- Mise en page exacte, libellés, couleurs (suivre le style existant).
- Raccourcis clavier supplémentaires s'ils ne créent pas de conflit.
- Structure interne du code (nouveaux fichiers `js/*.js` permis s'ils respectent l'ordre de chargement).
- Mise à jour de CLAUDE.md après chaque morceau.

## Hypothèses

- D'autres decks suivent la même convention (A = langue de départ, B = langue apprise, extras rattachés à B). Si ce n'est pas le cas, l'affichage inversé et les paires seront décalés pour ce deck (réglage par deck possible plus tard).
