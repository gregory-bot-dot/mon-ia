# Intégration de ChatGPT dans AI Hub — accès officiel en attente

Décision du 31 décembre 2026 : utiliser, si OpenAI l'autorise, l'abonnement ChatGPT personnel comme fournisseur textuel supplémentaire d'AI Hub. Les applications continuent à passer par ANGUS pour les demandes orchestrées. Aucun accès payant supplémentaire, aucune dépendance obligatoire à ChatGPT.

## État et prérequis

- AI Hub est une application web hébergée avec un backend Cloudflare Worker (`ai-hub-proxy`). Le dépôt public seul ne suffit pas à démontrer l'éligibilité au programme local/open source.
- La documentation OpenAI demande aux applications hébergées à distance de manifester leur intérêt et de recevoir un accès autorisé. L'identité seule ne donne pas droit à l'inférence.
- Vérifier d'abord l'accès à [OAuth apps](https://platform.openai.com/oauth-apps). Si indisponible, utiliser le [formulaire officiel](https://openai.com/form/sign-in-with-chatgpt-interest/) en demandant **Sign in and ChatGPT plan use for AI requests**. Déclarer honnêtement le caractère personnel du projet.
- L'intégration est **non activée** tant que les droits, l'identifiant OAuth, les permissions d'inférence et le contrat officiel applicable à cette application hébergée ne sont pas confirmés.
- Références : [demander un client ID](https://developers.openai.com/siwc/request-client-id), [connexion depuis un site](https://developers.openai.com/siwc/website), [utiliser son plan](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites), [conditions des applications hébergées](https://developers.openai.com/siwc/token-sharing-open-source).

## Architecture cible

```text
Applications -> ANGUS -> AI Hub -> ChatGPT (si autorisé et activé)
                              -> Groq / OpenRouter / Gemini / Cloudflare
```

Le chat natif d'AI Hub doit bénéficier du même fournisseur optionnel. Aucun changement de contrat entre ANGUS et AI Hub. Conserver les autorisations applicatives et les profils de routage existants. Ne pas modifier le parcours Firebase ni remplacer l'authentification actuelle par ChatGPT.

### Connexion

1. Autoriser séparément l'usage des capacités IA du compte, sans demander les identifiants ChatGPT, cookies, clé API ou accès à l'historique des chats.
2. Enregistrer un client OAuth et une URL de retour HTTPS exacte dédiée au Worker. L'URL définitive sera choisie et enregistrée une fois le contrat partenaire confirmé (elle ne doit pas être présentée comme déjà opérationnelle).
3. Utiliser Authorization Code + PKCE, état temporaire anti-CSRF, nonce si OIDC, validation de l'émetteur, audience et identité. Liaison à l'utilisateur AI Hub existant et consentement explicite. Ne pas transférer un jeton OpenAI aux applications clientes ni à ANGUS.
4. Conserver les credentials côté serveur avec protection et séparation par utilisateur, révocation, expiration et renouvellement documentés. Aucun secret dans GitHub, le navigateur, les journaux ou les résultats. Fournir l'option Déconnecter et arrêter l'usage immédiatement.
5. Séparer identité, autorisation d'inférence et disponibilité du quota. Avant tout appel vérifier que l'usage couvert par le plan est autorisé, sans crédit supplémentaire payant; ne pas basculer vers une clé API facturée. Si cette garantie n'est pas disponible pour l'intégration partenaire, ne pas activer ce fournisseur.

## Travaux après obtention de l'accès

- Ajouter un fournisseur optionnel et son adaptateur Responses API selon les modèles/scopes effectivement autorisés (pas de modèles ni d'URL privés supposés).
- Le catalogue (`provider-catalog.js`), les transports (`ai-chat-transport.js`, `ai-provider-adapters.js`), la complétion d'ANGUS (`angus-ai-completion.js`) et le routeur partagé (`ai-router.js`) sont les points d'intégration identifiés. Ne pas présumer que l'adaptateur chat-completions est compatible.
- Prévoir une configuration désactivée par défaut, un état de connexion visible dans AI Hub, une préférence pour l'usage ChatGPT et les limites de l'utilisateur. Sans accès autorisé, conserver strictement le comportement existant.
- Le routeur actuel traite certains refus d'authentification comme terminaux : distinguer le refus de l'appelant, qui doit **rester terminal**, de l'expiration/révocation d'un accès au fournisseur facultatif. Pour ce dernier uniquement, l'ignorer dans la liste de candidats et utiliser les autres fournisseurs déjà autorisés pour cet utilisateur. Ne jamais emprunter les credentials d'un autre utilisateur, modifier la sécurité HMAC d'ANGUS ni relancer une action à effet de bord.
- Préserver les budgets de requête, la supervision, le refus des modèles non autorisés et le traitement des quotas. N'autoriser que les modèles gratuits ou les capacités incluses et explicitement consenties. Les fournisseurs de secours exacts dépendent des autorisations, des capacités requises et de leur disponibilité.
- Si l'abonnement devient gratuit, ne maintenir ChatGPT que si le contrat officiel permet encore l'inférence incluse sur ce plan; sinon l'écarter automatiquement. Si le quota ChatGPT est épuisé, ne pas acheter/utiliser de crédits payants : fallback. Si tous les fournisseurs sont indisponibles, rendre une erreur temporaire récupérable et conserver le travail déjà effectué; ne pas promettre un traitement en arrière-plan si le client ne le supporte pas.

## Validation avant activation

| Cas | Résultat attendu |
|---|---|
| Accès non autorisé ou fonctionnalité désactivée | Routage historique inchangé, aucun appel ChatGPT |
| Compte autorisé, plan et quota inclus disponibles | Appel ChatGPT avec consentement, modèle confirmé |
| Désabonnement, révocation, expiration non renouvelable | Ignorer ChatGPT, fallback gratuit autorisé |
| Quota épuisé, timeout, modèle incompatible | Fallback borné, aucune facturation supplémentaire |
| Appelant ou application non autorisé | Refus terminal, aucune requête de secours |
| Tous les fournisseurs indisponibles | Erreur récupérable, pas de nouvelle facturation |
| Déconnexion | Jetons révoqués/supprimés, autres fournisseurs préservés |
| Chat AI Hub + missions ANGUS | Même politique, contrats préservés |

Exécuter les tests de routage, d'autorisation, de supervision et de contrats existants, puis des essais simulés spécifiques; n'effectuer un essai réel qu'après consentement et vérification de l'accès inclus. Vérifier ensuite une mission courte What If Lab et une demande Storylab depuis l'iPhone. Éviter les appels de médias (images, vidéo, audio) via cette intégration tant que leurs capacités et coûts n'ont pas été explicitement confirmés.
