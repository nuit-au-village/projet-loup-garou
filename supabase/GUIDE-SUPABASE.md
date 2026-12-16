# Installer la base de données dans Supabase (environ 5 minutes)

Tu n'as rien à écrire toi-même : tu actives une option, puis tu colles un fichier déjà prêt.
Ne partage jamais la clé « secret » ni la clé « service_role ». La clé « publishable » que tu m'as donnée, elle, est faite pour être publique.

## Étape 1 : autoriser les joueurs sans compte

Les joueurs ne créent pas de compte. Le site leur donne une « identité invitée » invisible, pour qu'ils retrouvent leur place s'ils quittent la page ou si le téléphone se met en veille.

1. Ouvre ton projet sur supabase.com.
2. Dans le menu de gauche, clique sur **Authentication**, puis sur **Sign In / Providers**.
3. Active l'interrupteur **Allow anonymous sign-ins**.
4. Clique sur **Save changes** en bas.

## Étape 2 : créer les tables et les règles

1. Dans le menu de gauche, clique sur **SQL Editor**.
2. Clique sur **+ New query**, ou sur « + » en haut.
3. Ouvre le fichier `01-base-de-donnees.sql`, sélectionne tout le texte et copie-le.
4. Colle-le dans la grande zone blanche de Supabase.
5. Clique sur **Run**, en bas à droite. Supabase peut afficher un avertissement qui parle d'opération « destructive » : c'est normal, clique sur **Run this query**.
6. Le message attendu est **Success. No rows returned**.

Lance ce fichier une seule fois. Si tu le relances, Supabase répondra « already exists » : ce n'est pas grave, la base est déjà installée.

## Étape 3 : vérifier

- Dans **Table Editor**, tu dois voir 4 tables : `salons`, `joueurs`, `votes` et `historique`. Elles sont vides, c'est normal.
- Dans **Storage**, tu dois voir un rangement nommé `photos`, marqué « Private ».

Si un message rouge s'affiche, fais une capture d'écran et envoie-la-moi.

## Ce que fait le fichier

| Partie | Rôle |
|---|---|
| `salons` | Une partie : son nom, son code secret, la phase (nuit ou jour), le numéro du jour, le maire, le vote en cours, les réglages et le minuteur. |
| `joueurs` | Les joueurs d'un salon : pseudo, photo, prêt ou non, vivant ou éliminé, expulsé ou parti. |
| `votes` | Les votes en cours, dans l'ordre où ils arrivent, pour afficher les photos dans l'ordre. |
| `historique` | Le journal de la partie, que seul le MJ peut lire. |
| `photos` | Les photos des joueurs. Elles sont privées : seules les personnes du même salon peuvent les voir. |
| Actions | Créer un salon, rejoindre, être prêt, lancer, jour/nuit, minuteur, voter, clôturer, éliminer, ressusciter, désigner le maire, expulser, quitter, terminer, relancer, rejouer. Chaque action vérifie les droits sur le serveur. |
| Direct | Tout changement est envoyé immédiatement à tous les téléphones du salon. |
