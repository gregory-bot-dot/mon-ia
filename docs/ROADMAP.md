# AI HUB — Feuille de route

Dernière revue : 22 décembre 2026

## Vision

AI HUB est la passerelle centrale des capacités IA et des services API externes de l’écosystème. Il conserve les clés et jetons côté serveur, contrôle les accès par utilisateur et application, vérifie les quotas et conditions d’utilisation, puis expose des contrats stables à ANGUS et aux applications autorisées.

AI HUB ne remplace pas ANGUS : ANGUS reste le coordinateur des missions, agents, compétences, mémoire métier, permissions applicatives et vérification des résultats.

## Principes non négociables

- Priorité absolue aux services réellement gratuits.
- Aucun modèle ou service payant activé par défaut.
- Aucune bascule automatique vers un fournisseur payant.
- Gratuité vérifiée au niveau du modèle ou du service, pas seulement du fournisseur.
- Clés API chiffrées côté Worker ; jamais renvoyées au navigateur, inscrites dans les logs ou dans Git.
- Isolation par utilisateur et par application.
- Quotas, disponibilité, restrictions commerciales, confidentialité et conditions de conservation documentés.
- Les services personnalisés restent inactifs tant que leur compatibilité et leur gratuité ne sont pas vérifiées.
- Aucun déploiement Cloudflare n’est réputé effectué sans preuve explicite.

## 1. Gestionnaire de fournisseurs IA

### État vérifié dans le dépôt
- Catalogue Groq et OpenRouter présent dans le Worker.
- D1 ai-hub-providers configuré dans wrangler.toml.
- Gestionnaire « Fournisseurs IA » ajouté à l’interface.
- Catalogue et métadonnées de connexions lus depuis D1.
- Clés sauvegardées chiffrées AES-GCM dans D1 ; nouvel enregistrement en état pending.
- Test de connexion disponible dans le code pour Groq, OpenRouter et Gemini ; le parcours Gemini reste à déployer et à tester réellement.
- Les connexions personnalisées ne peuvent pas être activées sans vérification de gratuité.
- Le routage conversationnel utilise encore les secrets historiques d’environnement pour Groq/OpenRouter ; le gestionnaire D1 n’est pas encore le runtime central des appels de chat.
- Gemini est maintenant raccordé dans le code au catalogue D1, au stockage chiffré, au test natif generateContent et au runtime conversationnel avec conversion du flux vers le format SSE attendu par l’interface. Les modèles Gemini Helium et Hydrogen sont référencés comme gratuits sur le niveau Standard ; le déploiement Worker, le test avec la clé réelle et la validation conversationnelle restent à faire.

### Gemini — code ajouté, validation en attente
- Catalogue D1 : Gemini Helium et Gemini Hydrogen.
- Clé stockée chiffrée côté Worker ; déchiffrement réservé aux appels serveur après test réussi.
- Confirmation explicite exigée dans l’interface : projet Google AI Studio au niveau gratuit et sans facturation Cloud active. Sans cette confirmation, la clé Gemini n’est pas enregistrée.
- Test natif generateContent avec en-tête x-goog-api-key.
- Adaptateur conversationnel : conversion des messages, flux SSE normalisé pour l’interface et réponse JSON non-streaming.
- Prochaine vérification : déployer le Worker, ajouter la clé depuis l’onglet Fournisseurs IA (jamais dans le chat), tester la connexion puis une conversation en streaming et une requête non-streaming.
- Confirmer le statut gratuit du projet dans AI Studio et contrôler les quotas effectifs avant de laisser Gemini activé.

Références officielles :
- https://ai.google.dev/gemini-api/docs
- https://ai.google.dev/gemini-api/docs/pricing
- https://ai.google.dev/gemini-api/docs/rate-limits

Note de tarification : le niveau gratuit Gemini est limité à certains modèles. Les limites varient selon le projet et le modèle ; la page AI Studio du projet reste la référence pour les quotas effectifs. Les fonctions de grounding, outils et services annexes peuvent avoir une tarification distincte et sont exclues de la première intégration. La tarification officielle indique également que les contenus envoyés via le niveau gratuit peuvent être utilisés par Google pour améliorer ses produits : ne pas transmettre de données familiales, personnelles ou professionnelles sensibles à Gemini gratuit sans décision explicite et contrôle des autorisations applicatives.

## 2. Gestionnaire de services API non-IA

Créer un espace distinct « Services API » dans AI HUB. Il ne doit pas être confondu avec le catalogue des fournisseurs de modèles IA.

Chaque service doit décrire :
- nom, catégorie, éditeur et documentation officielle ;
- endpoint et protocole ;
- clé ou OAuth requis, le cas échéant ;
- gratuité, quotas, carte bancaire et restrictions d’usage ;
- conditions de confidentialité et de conservation ;
- état de disponibilité et dernier test ;
- applications et utilisateurs autorisés ;
- limites, alertes et politique de désactivation.

### Premiers services à étudier
- Open Food Facts : produits, ingrédients, allergènes et données nutritionnelles.
- IGN / Géoplateforme : adresses et données géographiques françaises.
- Open-Meteo : météo, sous réserve de licence et d’usage commercial autorisé.
- transport.data.gouv.fr : données ouvertes de transport.
- data.gouv.fr : jeux de données publics français.
- Nager.Date : jours fériés.
- OpenStreetMap : données cartographiques, en respectant les politiques de chaque service.
- Frankfurter : taux de change.
- OpenAQ : qualité de l’air.

Aucune de ces intégrations n’est considérée comme faite tant que les conditions officielles, limites, tests et permissions ne sont pas vérifiés.

## 3. Contrat ANGUS et applications

- Définir une API serveur-à-serveur versionnée.
- Authentifier l’application appelante et vérifier le contexte utilisateur délégué.
- Limiter chaque autorisation à une application, un service, une opération et un utilisateur.
- Retourner des résultats normalisés, l’origine, la date et les limites éventuelles.
- Conserver les clés dans AI HUB ; ne jamais les transmettre à ANGUS ou au navigateur.
- ANGUS reste responsable de l’orchestration et de la vérification métier.
- Chaque application conserve ses données, son interface et ses autorisations propres.

## 4. Routage, quotas et supervision

- Routage selon capacité, disponibilité, quota et statut de gratuité.
- Secours uniquement entre fournisseurs et modèles gratuits préalablement autorisés.
- Suivi des appels, latences, erreurs et consommations lorsque l’API les expose.
- Désactivation temporaire si le tarif, les conditions ou la disponibilité ne sont plus vérifiés.
- Aucune promesse de quota illimité : les limites dépendent des comptes et des offres des fournisseurs.

## 5. Ordre de réalisation

1. Finaliser la gestion et le test sécurisé de Gemini.
2. Créer le catalogue distinct des services API non-IA.
3. Intégrer les premières API utiles et documenter leurs conditions.
4. Définir le contrat de consommation serveur-à-serveur.
5. Connecter ANGUS en lecture seule, puis étendre aux applications autorisées.
6. Ajouter le routage, la supervision, les quotas et les alertes.
7. Valider chaque parcours dans l’environnement déployé, notamment sur iPhone.

## Statuts de validation

Une étape n’est déclarée terminée que si le code est présent sur la branche attendue, les tests pertinents réussissent, le déploiement requis est confirmé et le parcours réel est vérifié. Un commit ou une compilation réussie ne prouve pas à lui seul le fonctionnement en production.

## 6. Unification du catalogue — phase 1

Le module serveur `provider-catalog.js` fournit désormais les références communes (fournisseurs, endpoints et modèles) à l'administration, au chat et aux missions ANGUS. Les adaptateurs conservent leurs contrats actuels, notamment l'ordre de secours, les noms de secrets et les permissions.

Les tests locaux, sans appels externes ni secrets réels, se lancent avec Node.js 22+ :

```sh
node --test tests/*.test.mjs
```

Cette étape ne fusionne pas encore les moteurs de routage, ne modifie pas les quotas et n'autorise aucun fournisseur supplémentaire pour ANGUS. La validation en production reste à faire après intégration.
