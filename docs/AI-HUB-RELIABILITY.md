# AI HUB — Fiabilité V1 + V2 + V3 + V4

Branche de préparation : feature/ai-hub-reliability. Aucun nouveau fournisseur activé automatiquement, aucun changement de secret, aucune nouvelle autorisation ANGUS. Les points d'entrée et les formats de réponse historiques sont conservés.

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

À prévoir ensuite : budget de tokens précis par modèle, vérification des quotas officiels, catalogue Awesome-FreeLLM-APIs en lecture seule et fournisseurs supplémentaires vérifiés. Ne jamais activer automatiquement une offre non vérifiée.

## V3 — Supervision et consommation observée

- L'écran **Fournisseurs IA → Supervision IA** affiche les connexions actuellement configurées, les observations par modèle, l'heure de reprise possible, le dernier statut HTTP/erreur, la latence et les compteurs du jour UTC. Il ne lance aucune requête de génération et ne se rafraîchit pas périodiquement.
- `GET /api/v1/providers/supervision` exige une session Firebase AI HUB (pas une session des applications Menu ou OPM). L'API ne permet pas de modifier les suspensions et ne reçoit aucun identifiant de connexion arbitraire. Elle ne retourne ni secret, ni empreinte, ni contenu de conversation. Les clés Worker sont des pools partagés : leurs compteurs agrègent les appels effectués avec ces clés. Les clés identiques sont dédupliquées par fournisseur. Les connexions chiffrées sont limitées aux connexions actives les plus récentes du demandeur, jamais celles d'un autre propriétaire même si ANGUS peut les utiliser.
- Migration additive `0006_ai_provider_usage.sql` : une ligne par fournisseur, pool de quota, modèle et jour UTC, mise à jour atomiquement après chaque tentative réelle. L'écriture supplémentaire est effectuée dans le même budget best-effort de 500 ms que la santé. Une migration manquante ou une écriture perdue n'interrompt pas l'inférence. Les compteurs ne sont donc pas un registre comptable exhaustif ; aucun historique n'est reconstruit avant activation.
- Les compteurs distinguent les tentatives, les réponses acceptées/démarrages de flux, les 429 et les tokens déclarés par le fournisseur lorsque la réponse complète fournit un total valide. Les flux sont comptés au démarrage (leur fin et leurs tokens ne sont pas mesurés). Les autres routes historiques, les tests de connexion et les usages externes à AI HUB/ANGUS ne sont pas comptés. Pas d'estimation du quota restant ni de promesse de gratuité à partir de ces observations.
- Une période de suspension expirée ne prouve pas qu'un fournisseur est de nouveau opérationnel. L'état affiché reste à revalider en attendant une observation. Les données journalières sont conservées dans D1 ; l'écran ne demande que le jour courant. Une politique de conservation/purge reste à définir.
- Avant production : sauvegarder D1, vérifier le schéma historique, appliquer 0005 puis 0006 avec autorisation, compiler les deux Workers, puis vérifier l'affichage sur Safari et les routes réelles. Aucun changement de secret, autorisation ANGUS, offre ou fournisseur.

Validation locale V3 : 62 tests simulés, dont tests SQL SQLite de l'agrégation et des suspensions, isolation des clés, autorisation de lecture et fonctionnement quand 0006 n'est pas appliquée. Pas de test des quotas fournisseur réels ni de déploiement.

## V4 — Découverte de fournisseurs et préparation Workers AI

Revue du 29 décembre 2026 à partir d'[Awesome Free LLM APIs](https://github.com/open-free-llm-api/awesome-freellm-apis), catalogue communautaire traité comme une piste et non une autorisation de génération.

- [Tarification Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) : 10 000 neurones gratuits par jour, réinitialisation à 00:00 UTC ; au-delà, le plan Workers Free bloque, mais Workers Paid peut facturer. Des modèles sont exclusivement payants. Le modèle texte [Llama 3.3 70B FP8 Fast](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/) figure au catalogue officiel et est absent de la liste des modèles exigeant le plan payant consultée à cette date. Aucun appel réel ni contrôle du compte Cloudflare n'a été effectué.
- [Cerebras](https://inference-docs.cerebras.ai/console/account-billing) : crédit d'essai de 5 USD expirant après 30 jours avec moyen de paiement vérifié ; pas de fournisseur durablement gratuit confirmé.
- [Cohere](https://docs.cohere.com/docs/rate-limits) : clés d'essai gratuites limitées à 1 000 appels mensuels ; production payante, donc évaluation uniquement.
- [GitHub Models](https://docs.github.com/en/github-models) : service retiré le 30 juillet 2026. NVIDIA NIM, Mistral et OVHcloud restent à vérifier.
- `GET /api/v1/providers/discovery` affiche cette sélection avec sources officielles et décisions dans le gestionnaire. Session Firebase AI HUB requise ; lecture seule, sans base ni requête fournisseur ; le catalogue est un instantané révisé manuellement, jamais un import automatique d'URL ou de modèle.

### Workers AI : activation conditionnelle, volontairement désactivée

Le binding AI existe déjà dans wrangler.toml. Le nouvel adaptateur texte est limité au modèle unique `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, aux sessions Firebase AI HUB et au choix manuel du fournisseur dans le chat. Le routeur commun gère la santé et les compteurs ; le quota de compte explicite (3036) est suspendu jusqu'au prochain jour UTC. Pas de secours automatique après une demande Workers AI ; pas d'ANGUS, d'image ou d'outil. Requête texte limitée à 24 000 caractères sérialisés, sortie demandée à 1 024 tokens au maximum. Le résultat natif est ramené au format SSE historique une fois complet, sans streaming incrémental. En cas de timeout la liaison native peut continuer côté fournisseur ; le code ne lance pas une nouvelle génération.

**Ne pas activer sans vérifier le compte en direct.** Avant activation, vérifier dans Cloudflare que le compte est bien Workers Free, qu'aucune facturation AI Gateway ou crédit payant ne finance le binding, puis après autorisation de production définir la variable de Worker `AI_HUB_WORKERS_AI_FREE_CONFIRMED` à la chaîne `true`. Sans cette variable ou avec une autre valeur, le serveur interdit l'exécution même si le binding existe, et l'option du chat est désactivée. Cette variable est une attestation opérateur, pas une vérification automatique du forfait ; la retirer avant tout changement de plan. Le code V4 ne modifie ni cette variable ni les usages historiques de Workers AI (par exemple transcription).

Validation simulée V4 : 71 tests. Aucune clé ajoutée, aucune activation, aucune migration, aucune fusion ni livraison en production. Les offres et les modèles peuvent évoluer ; une nouvelle revue officielle est indispensable avant activation.
