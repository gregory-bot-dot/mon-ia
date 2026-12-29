# AI HUB — Fiabilité V1 + V2

Branche de préparation : feature/ai-hub-reliability. Aucun nouveau fournisseur, aucun changement de secret, aucune nouvelle autorisation. Les points d'entrée et les formats de réponse historiques sont conservés.

## Comportement

- Chat et ANGUS partagent la table additive `ai_provider_health` et le même identifiant de quota (empreinte SHA-256 de la clé, jamais la clé elle-même). Les suspensions sont propres au modèle et à la connexion, sauf quota de compte OpenRouter explicitement identifié par le classificateur commun.
- HTTP 429 : `Retry-After` en secondes ou date HTTP, sinon 60 s ; un quota journalier explicitement identifié par le classificateur commun sans en-tête est réévalué après une heure. HTTP 404 : réévaluation après cinq minutes. Une suspension ignorée n'est pas prolongée.
- Les erreurs de lecture/écriture de la table de santé n'interrompent pas les appels existants ; les opérations de métadonnées sont bornées à 500 ms. Cela ne remplace pas un limiteur global de quotas concurrents.
- Chat : 45 s de budget de routage, trois tentatives au maximum ; 15 s par tentative standard, 25 s si la sortie demandée est longue. En streaming, ce budget couvre le démarrage jusqu'aux premier contenu assistant, pas toute la génération. Une fois la réponse démarrée, 30 s maximum d'inactivité entre chunks et 120 s de durée de lecture sont visées ; une réponse interrompue n'est pas rejouée automatiquement.
- ANGUS : 58 s de budget de routage, quatre tentatives effectives au maximum ; 18 s pour la tentative principale simple, 28 s pour une mission complexe. En cas de quota Groq, OpenRouter Free reste le premier secours et Groq 20b est priorisé avant les derniers spécialistes.
- Sorties bornées : 2 048/4 096 tokens chat ; 1 024–4 096 ANGUS selon le besoin (plan : 2 500 ; vérification : 1 200 ; dossier final : 4 096). Ce sont des maxima demandés au fournisseur, non une mesure réelle de la consommation ni une garantie de résultat.
- Seul l'historique optionnel ancien est réduit à un budget de 24 000 caractères sérialisés ; le dernier message, les instructions système et le contexte documentaire existant ne sont pas coupés davantage. La limite en caractères n'est pas un tokenizer.
- Réponses vides, JSON de plan invalide, 404, timeout et sorties complètes tronquées sont des erreurs de génération, pas des succès. La validation structurelle de plan ne remplace pas le contrôle métier ANGUS.
- Les clés et autorisations existantes restent distinctes entre chat/ANGUS. Les nouveaux fournisseurs, notamment Cloudflare Workers AI en conversation, restent hors de ce lot. Les requêtes OpenRouter restent limitées aux identifiants gratuits intégrés.

## V2 — Routage et transport mutualisés

- `ai-router.js` orchestre la sélection des candidats, les délais, les suspensions, le nombre maximal de requêtes effectives et les erreurs non réessayables. Les politiques restent distinctes : Groq prioritaire pour ANGUS, et conservation du choix explicite (ou du défaut historique) dans le chat.
- `ai-provider-adapters.js` centralise les points d'entrée fixes Groq, OpenRouter et Gemini, les formats de requête et la validation des réponses complètes. Gemini reste exclusivement chat ; aucune autorisation ANGUS n'a été ajoutée.
- `ai-provider-errors.js` classe les réponses HTTP, les erreurs présentes dans un JSON HTTP 200 et celles du SSE, sans exposer le texte du fournisseur. Les corps d'erreur sont limités à 16 Kio et à 300 ms de lecture. Les diagnostics conservent les codes contrôlés et les statuts, pas les messages libres.
- Chat : en cas de quota Groq 120b, OpenRouter Free est tenté avant Groq 20b ; une partie du budget est réservée au dernier secours. En cas d'image, seuls les modèles déclarés compatibles dans le catalogue historique sont admissibles ; pas de Groq textuel. ANGUS refuse une analyse si toutes les images fournies sont invalides. Ce catalogue n'est pas une preuve de compatibilité réelle.
- Une erreur d'authentification, de paiement ou d'autorisation du fournisseur principal est conservée et ne déclenche pas automatiquement un autre fournisseur. Pour un secours refusé, les autres modèles du même fournisseur sont ignorés ; un autre fournisseur déjà autorisé peut rester candidat. Le routeur et l'adaptateur vérifient chacun leur liste de modèles.
- Les erreurs en début de flux permettent un secours ; après exposition du flux au client, le routage ne rejoue jamais la demande. L'état de santé actuellement enregistré en streaming représente le démarrage, pas la réussite de la génération entière.
- Le nombre d'appels réels est borné ; les candidats suspendus ne consomment pas de tentative. Les règles de quota ne constituent pas une garantie d'absence de concurrence entre deux requêtes simultanées.

## Validation et production

Tests simulés (55 tests au terme de V2) : `node --test tests/*.test.mjs` (Node 22 récent ou 24). Les tests de santé exécutent la migration 0005 sur SQLite en mémoire via un adaptateur D1 simulé ; aucun modèle externe n'est appelé. Le compte Cloudflare et les limites/tarifs réels ne sont pas interrogés par les tests.

Avant toute livraison en production : vérifier le schéma D1 réel et les migrations déjà appliquées (le schéma historique 0001 et le code d'administration ne concordent pas parfaitement) ; faire une sauvegarde et appliquer la migration additive 0005 uniquement après autorisation ; vérifier la compilation dry-run des Workers et les tests des applications ; fusionner/déployer seulement après validation explicite. Sans 0005, les appels peuvent continuer mais les suspensions ne sont pas persistées.

À prévoir ensuite : budget de tokens précis par modèle, quotas et usage agrégés par fournisseur, tableau de supervision, catalogue Awesome-FreeLLM-APIs en lecture seule et fournisseurs supplémentaires vérifiés. Ne jamais activer automatiquement une offre non vérifiée.
