# Cahier des charges — Studio WhatsApp

## 1. Objectif

Faire évoluer Studio WhatsApp en un atelier simple et cohérent pour préparer des affiches, des vidéos courtes, des créations musicales et des présentations. Les créations et les médias doivent rester modifiables, prévisualisables et exportables depuis un même espace, sans obliger l'utilisateur à refaire son travail dans plusieurs outils.

Le produit vise d'abord un usage individuel, local et pratique. Il ne cherche pas à remplacer immédiatement un logiciel professionnel de montage.

## 2. Architecture actuelle

L'application est une PWA monopage :

- `index.html` contient la navigation, l'éditeur d'affiche, Musique, Prédication, l'historique et la majorité de la logique.
- `sound-bank.js` et `sound-bank.css` portent l'interface et le traitement de la Banque de sons.
- `sw.js` met en cache les ressources de l'application.
- IndexedDB stocke les projets, ressources musicales, prédications et sessions de sons. Les versets personnels sont conservés dans le stockage local du navigateur.
- Les fonctions de sauvegarde et certains imports/exports regroupent des données locales dans un fichier JSON.

### Espaces et fonctions déjà présents

| Espace | Fonctions actuelles |
|---|---|
| **Affiche** | Édition du texte, du fond, des images et du format ; aperçu et export PNG. |
| **Rédaction > Nettoyer un texte IA** | Retrait des marqueurs de mise en forme sélectionnés (astérisques par défaut, émojis en option) ; ajoute un point en fin de ligne si un émoji la termine sans ponctuation. Le texte est traité localement et peut être copié. |
| **Bibliothèque > Versets** | Recherche dans les versets intégrés ou personnels ; ajout à la bibliothèque ; insertion dans l'affiche ou ajout à une prédication. |
| **Historique** | Enregistrement et récupération des affiches, sauvegarde et restauration JSON. |
| **Audio > Musique** | Préparation d'un visuel musical vertical, réglage de l'extrait et export vidéo avec son. |
| **Audio > Banque de sons** | Enregistrement de sons nommés et découpage d'un fichier audio en segments exportables, avec classification automatique lettres/mots courts/polysyllabes, profils de durée et de pauses modifiables, timecode SRT et export JSON indépendant par mot, loupe d’onde de 1,6 s, réglages fins de 0,01/0,05 s, pré-écoute précise et test de la fin de chaque segment. |
| **Présentation > Prédication** | Création de diapositives publiques et privées, téléprompteur, enregistrement vocal, musique et export vidéo. |

### Relation Versets–Affiche

Le menu Versets est actuellement séparé dans la navigation, mais le verset est une source de contenu pour l'affiche : l'action « Utiliser dans l'affiche » insère le texte et sa référence dans l'éditeur. Il peut aussi être ajouté à une diapositive de prédication.

**Organisation recommandée :** garder la gestion complète de la bibliothèque dans Bibliothèque, mais rendre la recherche et l'insertion d'un verset disponibles directement depuis **Affiche > Texte**. L'utilisateur ne devrait pas avoir à comprendre un changement de menu pour placer un verset sur son affiche.

## 3. Principes essentiels

1. **Un parcours par résultat** : partir d'une affiche, d'une vidéo, d'une musique ou d'une présentation, puis accéder aux outils nécessaires dans cet espace.
2. **Des outils liés au contexte** : Texte, Versets, Fond, Image et Format servent le même résultat « Affiche » ; ils ne doivent pas apparaître comme des destinations indépendantes sans lien visible.
3. **Préserver le travail** : sauvegarde automatique, historique, annulation/rétablissement et sauvegarde exportable.
4. **Prévisualiser avant export** : afficher le résultat final, le format, la durée et les éléments qui seront inclus.
5. **Traiter localement par défaut** : demander les permissions micro ou fichiers au moment utile et expliquer clairement les limites du navigateur.
6. **Rester simple** : préférer une petite fonction fiable à un éditeur complexe rempli de réglages rarement utilisés.

## 4. Évolutions essentielles à ajouter

### Priorité 0 — Navigation et cohérence

- Proposer un accès à « Insérer un verset » depuis Affiche > Texte, avec recherche, aperçu de la référence et choix du bloc à remplacer ou créer.
- Garder Bibliothèque > Versets pour gérer, importer et rechercher l'ensemble des versets.
- Clarifier le point d'entrée de chaque résultat : Affiche, Vidéo, Musique ou Présentation.
- Garder Historique et Sauvegarde comme fonctions transversales, plutôt que de les mélanger aux réglages de l'affiche.
- Montrer un retour explicite lorsqu'une action change de résultat, par exemple « Le verset a été ajouté à l'affiche » ou « La diapositive est prête ».

**Critère d'acceptation :** depuis l'éditeur d'affiche, l'utilisateur peut chercher un verset et l'insérer sans quitter le contexte Affiche ; il peut toujours gérer sa bibliothèque complète depuis Bibliothèque.

### Priorité 1 — Projets et ressources réutilisables

- Donner à chaque création un nom, un type, une date de modification et un état brouillon/enregistré.
- Distinguer clairement le projet modifiable de son fichier exporté.
- Permettre de retrouver les images, pistes et enregistrements utilisés par une création, avec une indication de leur disponibilité locale.
- Ajouter des messages compréhensibles quand le stockage est plein, qu'un média manque ou qu'un navigateur ne prend pas en charge un codec.
- Garder l'export JSON pour restaurer les données locales ; expliquer ce qu'il inclut avant l'export et la restauration.

**Critère d'acceptation :** après fermeture et réouverture du même site dans le même navigateur, un projet enregistré peut être repris ; une sauvegarde JSON restaure les données qu'elle contient sur un navigateur compatible et signale les médias qui doivent être réimportés.

### Priorité 2 — Montage vidéo simple

L'application prépare déjà une vidéo musicale et des vidéos de prédication. Un premier espace de montage guidé par script est maintenant disponible dans **Vidéo**.

- La version actuelle permet d'importer un audio, de choisir une palette d'affiche, puis de copier un prompt à fournir à une IA avec un SRT ou une transcription. Le prompt reprend la liste des modèles d'affiche réellement disponibles dans Prédication et demande de varier les styles. Le JSON retourné fournit les scènes, les minutages, les sous-titres synchronisés, le modèle choisi par scène et les prompts d'images assortis à la palette ; ces derniers sont affichés avec leurs horaires et copiables individuellement ou en bloc. L'import d'un SRT dans l'app reste facultatif.
- Une scène peut être une affiche de verset, une affiche de texte ou une photo avec du texte superposé. Les scènes du script sont minutées et réordonnables ; une vraie image peut être jointe à chaque scène de type image.
- L'export couvre la piste complète, en vertical 9:16 ou horizontal 16:9, dans un format MP4 ou WebM disponible dans le navigateur. Les fichiers de travail restent dans le stockage local.
- Les évolutions restantes comprennent le découpage de médias, les clips vidéo comme scènes, les transitions, une timeline plus détaillée et des options avancées de mixage.

- Étendre le projet vidéo existant aux clips vidéo, aux pistes multiples et aux opérations de découpage.
- Afficher une timeline compréhensible avec les débuts, fins et durées des éléments.
- Permettre de réordonner les scènes, rogner ou découper un extrait, régler sa durée et vérifier le rendu.
- Proposer quelques transitions simples et facultatives, sans imposer des effets à chaque scène.
- Prévoir au minimum les formats verticaux 9:16 et horizontaux 16:9.
- Réutiliser, si possible, les repères de découpage et l'aperçu audio déjà présents dans Banque de sons.
- Signaler avant l'export les fichiers ou codecs qui ne peuvent pas être lus par le navigateur.

**Critère d'acceptation :** l'utilisateur peut fournir un script JSON préparé par une IA, vérifier l'ordre et les minutages des scènes, joindre les images nécessaires, prévisualiser les sous-titres sur l'audio puis exporter le montage.

### Priorité 3 — Audio et musique dans les créations

- Rendre visibles la durée, la forme d'onde et les points de début/fin d'un extrait.
- Permettre l'écoute de la sélection avant export et le réglage du volume.
- Distinguer clairement la musique, la voix enregistrée et les sons découpés.
- Dans un projet vidéo, conserver la synchronisation entre image et audio après modification ou découpe.
- Fournir un export individuel nommé pour les sons segmentés et un export de projet pour les pistes assemblées.

**Critère d'acceptation :** un extrait peut être écouté, renommé, ajusté, annulé puis exporté sans écraser le fichier source.

### Priorité 4 — Présentation et affiches

- Conserver la séparation entre contenu privé du téléprompteur et contenu public projeté.
- Permettre de reprendre une diapositive comme base d'une affiche, ou une affiche comme visuel de présentation, sans copier manuellement chaque élément.
- Rendre les réglages de format et de lisibilité visibles avant l'export ou la projection.
- Garder les modèles comme des choix facultatifs ; ne pas remplacer le contenu saisi sans confirmation.

**Critère d'acceptation :** les notes privées ne sont jamais visibles dans l'aperçu public ni dans l'export public ; les visuels restent lisibles au format choisi.

### Priorité 5 — Export, compatibilité et protection des données

- Présenter les formats réellement disponibles dans le navigateur (PNG, WAV/ZIP, MP4 ou WebM selon la prise en charge).
- Afficher une progression et des erreurs précises ; ne pas annoncer un export réussi si le fichier n'a pas été créé.
- Prévenir avant les tâches longues et indiquer que la page doit rester ouverte lorsqu'un export se fait en temps réel.
- Estimer ou surveiller l'espace local utilisé par les projets et les médias.
- Ne transmettre ni créations ni fichiers audio/vidéo à un serveur sans action explicite et information claire.
- Tester sur Chrome et Edge de bureau ainsi que sur les navigateurs mobiles ciblés, notamment les imports et codecs audio.

## 5. Ordre de réalisation recommandé

1. **D'abord** : clarifier la navigation et intégrer l'accès contextuel aux versets dans Affiche > Texte.
2. **Ensuite** : vérifier les parcours de sauvegarde/restauration, d'import et d'export sur les navigateurs ciblés.
3. **Puis** : concevoir et livrer un montage vidéo minimal (images, ordre, durée, son, aperçu, export).
4. **Enfin** : améliorer la réutilisation des ressources entre affiche, musique, vidéo et présentation.

## 6. À ne pas ajouter au premier périmètre

- Comptes utilisateurs, synchronisation cloud ou collaboration multi-utilisateur.
- Montage multipiste avancé comparable à un logiciel professionnel.
- Transcodage serveur obligatoire ou envoi automatique des médias en ligne.
- Découpage audio automatique fondé sur la reconnaissance des mots, sans contrôle manuel.
- Effets, transitions ou réglages qui compliquent le parcours sans répondre à un besoin concret.

