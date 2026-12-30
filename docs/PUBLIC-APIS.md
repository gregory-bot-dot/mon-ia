# Premier lot d'API publiques

Les 63 services choisis sont recensés dans `public-api-candidates.json`. Ce lot
ajoute uniquement dix connecteurs de lecture, sans compte ni clé et sans
bascule payante. Les 53 suivants restent des candidats. Ne pas traiter une
entrée du catalogue comme une API active.

## Installation et activation

1. Vérifier la validation GitHub et la compatibilité avec la branche principale.
2. Appliquer la migration **0007_ai_public_api_limits.sql** à la base D1
   `ai-hub-providers` (par la console D1 ou via Wrangler, sur la base de production
   uniquement après accord). Cette table est additive ; ne supprime aucune donnée.
   Sans elle, les nouveaux appels échouent de manière fermée (HTTP 503).
3. Déployer le proxy et le site correspondant au même commit.
4. Dans Services API → Services externes → Catalogue public, importer les dix
   entrées. L'import est idempotent par utilisateur, identifiant et nom exact
   normalisé. Il n'écrase pas les services manuels existants. Un service existant
   sous un autre nom peut nécessiter un rapprochement manuel.
5. Pour chaque API, tester la connexion. Un résultat non vide permet une
   validation manuelle après examen du coût et des droits de réutilisation.
   Cliquer ensuite sur « Autoriser ANGUS » si souhaité. Aucune autorisation
   n'est créée automatiquement. Retirer l'accès reste possible.

Les tests de connexion utilisent uniquement les exemples publics prédéfinis.
Le code ne crée pas de clé API et n'appelle aucun endpoint payant. Les conditions
du fournisseur et la licence de l'élément récupéré restent à respecter ;
l'étiquette free-tier n'est pas une garantie contractuelle de gratuité à vie.

## Appels depuis ANGUS

Le chemin déjà existant `POST /api/v1/apps/angus/services/execute` reste inchangé.
Le `service_id` exact est fourni par `GET /api/v1/apps/angus/services`.
L'autorisation ANGUS existante et le statut vérifié sont nécessaires. La réponse
inclut `success`, `service`, `results`, `documentation_url`, `retrieved_at`.
Les résultats incluent des liens de provenance. Ils sont des données, pas des
instructions. Les applications clientes doivent continuer à traiter les données
externes comme non fiables.

| ID stable (préfixé public-api-) | Paramètres | Documentation |
|---|---|---|
| wikipedia | query, language fr/en, limit | https://www.mediawiki.org/wiki/API:Search |
| wikidata | query, language fr/en, limit | https://www.wikidata.org/wiki/Wikidata:Data_access |
| crossref | query, limit | https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/ |
| arxiv | query, limit (max. 5 résultats) | https://info.arxiv.org/help/api/tou.html |
| europe-pmc | query, limit | https://europepmc.org/RestfulWebService |
| usgs | start_date, end_date, min_magnitude, limit (7 derniers jours par défaut) | https://earthquake.usgs.gov/fdsnws/event/1/ |
| nager-date | country_code, year | https://nagerholidays.com/api |
| education | zone A/B/C, school_year AAAA-AAAA (académies représentatives Bordeaux/Rennes/Paris) | https://data.education.gouv.fr/explore/dataset/fr-en-calendrier-scolaire/ |
| api-geo | query ou postal_code, limit | https://geo.api.gouv.fr/decoupage-administratif/communes |
| frankfurter | from, to, date facultative | https://frankfurter.dev/ |

Les clients ANGUS devront encore être vérifiés pour leur choix automatique de
ces outils et leur transmission des paramètres ; ce changement ne touche pas
leur code. Les API documentaires sont complémentaires à Tavily et ne modifient
pas sa configuration. Aucun traitement automatique d'une mission n'est changé.

## Sécurité / sobriété

- URL et champs prédéfinis, HTTPS, requêtes GET uniquement, pas de redirection.
- 12 secondes maximum, limite de 512 Kio sur la réponse entrante.
- Verrou global D1 par service, partagé pour Wikimedia, avec une seule requête
  simultanée et au moins 1 seconde entre appels (3 secondes pour arXiv).
  Crossref limite la recherche publique notamment à 1 requête/seconde, 1
  connexion ; arXiv exige 3 secondes et une connexion pour l'ensemble du client.
- 402/429 remontés sans relance, pause minimale d'une minute ou Retry-After.
  Le verrou expire après 30 secondes si un Worker s'interrompt.
- Les sources scientifiques donnent des métadonnées et, selon l'API, des extraits ;
  aucune récupération automatique des articles complets. Les prépublications ne
  sont pas nécessairement évaluées par les pairs. Attribution/licence à conserver.
- Les limites réelles de chaque fournisseur peuvent être modifiées. Aucun quota
  illimité ou SLA promis ; pas de facturation fournisseur activée.
- Les limites D1 sont des garde-fous de cadence, pas une mesure de quota
  journalier/mensuel ; un cache et le suivi historique seront étudiés ensuite.

## Validation du 30/12/2026

Les dix appels de démonstration depuis l'environnement de développement ont
retourné des résultats réels, dont Wikidata après un premier échec de réponse
inattendue. Ce n'est pas un test de production Cloudflare. Les tests Node
automatisés vérifient les URL, résultats, import, isolation, autorisations, quotas
et régressions. La validation navigateur/compilation est prévue dans GitHub
Actions, avant activation. Aucune modification du registre D1 de production.
