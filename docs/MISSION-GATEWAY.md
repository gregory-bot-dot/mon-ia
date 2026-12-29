# Passerelle de missions — What If Lab

Le navigateur What If Lab peut appeler AI HUB pour la planification, la lecture,
l'historique et l'avancement des missions ANGUS. ANGUS garde la gestion des
missions, les autorisations, l'identité Firebase et la vérification de propriété.
Les appels IA d'ANGUS continuent d'utiliser sa connexion serveur à AI HUB.

| Méthode | Route AI HUB | Route ANGUS |
| --- | --- | --- |
| POST | /api/v1/apps/what-if-lab/missions/plan | /api/v1/missions/plan |
| GET | /api/v1/apps/what-if-lab/missions/:id | /api/v1/missions/:id |
| GET | /api/v1/apps/what-if-lab/missions/:id/events | /api/v1/missions/:id/events |
| POST | /api/v1/apps/what-if-lab/missions/:id/advance | /api/v1/missions/:id/advance |

Les requêtes transmettent uniquement le jeton Firebase ANGUS de l'utilisateur.
Aucun jeton fournisseur ni jeton de service n'est envoyé au navigateur. Le
préfixe d'application est un identifiant de routage, non une preuve d'identité
de l'application. La passerelle ne crée ni autorisation ni droit d'accès
nouveau. L'origine GitHub Pages existante doit rester autorisée dans les
variables CORS d'AI HUB. Les erreurs ANGUS sont conservées et les actions POST
ne sont jamais rejouées automatiquement. Aucun appel IA supplémentaire n'est
généré par cette passerelle ; elle ajoute cependant un saut réseau. Le Worker utilise le même mode
`global_fetch_strictly_public` qu'ANGUS pour ses appels inter-Workers sur
workers.dev. Aucun retry automatique n'est exécuté.

Déployer et vérifier le Worker AI HUB avant de modifier le client What If Lab.
Tester une mission réelle (plan, historique, avance), puis intégrer Video Studio.
