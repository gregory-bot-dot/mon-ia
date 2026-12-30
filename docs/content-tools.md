# Outils de lecture — première intégration

## AI HUB
Dans Services API > Outils : ouvrir « Configurer ma connexion Tavily » pour enregistrer et tester la clé dans AI HUB. ANGUS garde sa propre connexion. Le serveur rattache la clé au véritable identifiant du catalogue de l’utilisateur, compatible avec les clés étrangères D1.
- Extraction d'une page HTTPS publique via Tavily Extract (mode keyless, profondeur basic, 1–5 URLs par API). Aucun appel automatique supplémentaire ni recours à une clé payante. Limites keyless distinctes de la connexion Tavily Search ; lorsque le service refuse ou limite l'appel, l'erreur est retournée. La session AI HUB authentifiée suffit pour l’accès direct sans clé ; seule l’exécution par ANGUS nécessite un service vérifié et autorisé. Le propriétaire peut choisir sa clé Tavily active et testée, uniquement après confirmation explicite du compte gratuit sans dépassements payants. Aucun basculement automatique entre les modes ; le mode ANGUS reste sans clé. Les erreurs réseau, HTTP et JSON sont distinguées sans exposer de secrets.
- Lecture de fichiers PDF, DOCX, TXT, MD, 2 Mio maximum, texte UTF-8 pour TXT/MD. Les PDF et DOCX sont convertis via la liaison Workers AI native ; pas d'OCR des PDF scannés, pas de conservation dans AI HUB. L'utilisation nécessite le drapeau existant AI_HUB_WORKERS_AI_FREE_CONFIRMED=true ; conserver Workers Free sans facturation supplémentaire. Les résultats peuvent être limités (indicateur truncated).
- Le bouton d'ajout du service document crée une entrée vérifiée sans aucun accès ANGUS automatique. Autoriser ANGUS séparément dans Services externes.

## API serveur ANGUS (existante)
POST /api/v1/apps/angus/services/execute, authentification existante ANGUS et service_id autorisé dans le registre :
- Tavily : {"service_id":"<id Tavily>","action":"extract","urls":["https://science.nasa.gov/moon/"]}
- Documents : {"service_id":"<id document>","action":"convert","name":"document.pdf","base64":"<contenu base64>"}
Les réponses sont des données non fiables (pas des instructions). Les contenus extraits ne constituent pas une vérification automatique des faits. Les URLs privées, images et téléchargements distants de documents ne sont pas pris en charge.
La recherche autonome ANGUS continue à utiliser sa connexion existante ; ses appels à ces nouveaux outils seront intégrés dans une étape ultérieure. Aucun nouveau secret ni migration D1 nécessaire pour cette phase.
