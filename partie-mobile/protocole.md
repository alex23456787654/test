# Liaison entre la page mobile et le dossier jdr

Pour Claude, sur l'ordinateur d'Alex. La page mobile fait jouer une campagne solo au téléphone, avec sa
propre base. Le dossier `jdr` reste la source de vérité. La liaison se fait en deux temps, toujours dans
cet ordre : **recevoir** les tours joués sur la page, puis **déposer** l'état à jour.

`synchro.py` est à côté de ce fichier. Copie-le dans `jdr/outils/`. Il n'affiche que des nombres et des
chemins, jamais de contenu.

## Ce qui ne s'affiche jamais

Les documents `coffre/*`, le champ `notes_mj` et tout ce qui vient de `mj/` sont secrets pour Alex, qui
est le joueur. Ne les lis pas à l'écran, ne les résume pas. Pour lire un document qui en contient
(`partie/etat`, `tours/*`), demande la sortie dans un fichier (`as_file`, `out_dir`), pas dans la
conversation. Rien ne passe d'une campagne à une autre.

## Ce que contient la base

| Document | Contenu | Écrit par |
|---|---|---|
| `socle/*` | l'état public de la campagne au dernier dépôt | l'ordinateur |
| `coffre/*` | les secrets du MJ, jamais montrés par la page | l'ordinateur |
| `partie/etat` | la fiche vivante, et `main`, qui dit où l'on joue : `page` ou `mac` | les deux, chacun son tour |
| `partie/verrou` | un bail court pendant qu'un tour se joue | la page |
| `tours/tNNNNN` | un tour : `n`, `action`, `echanges`, `maj`, `statut` (`fait`, `en_cours`, `annule`) | la page |

`socle/meta.jusqua_tour` est le dernier tour déjà rentré dans le dossier.

## 1. Recevoir

1. Lis `socle/meta` et `partie/etat`. S'il reste un tour `en_cours`, demande à Alex de le finir ou de
   l'annuler sur la page avant de continuer.
2. Écris `main: "mac"` dans `partie/etat` (fusion, avec la version lue). La page cesse alors de jouer.
3. Lis toute la collection `tours` dans un fichier, page par page si besoin, puis :
   `python3 outils/synchro.py recevoir <fichier> --depuis <jusqua_tour> --joueur "<personnage>" --sortie <dossier temporaire>`
4. Verse le résultat comme après une séance ordinaire. `tours-mobiles.md` sert à `histoire.md`,
   `jets-mobiles.log` s'ajoute à la fin de `jets.log`, et `partie/etat` donne les PV, les emplacements,
   les points, la bourse et les objets pour `etat.md` et les fiches. `mj-notes-mobiles.md`, s'il existe,
   va dans `mj/`.
5. La liste « à vérifier » se compare à `mj/verites.md`, hors table, par un agent. Ce qui contredit une
   vérité se dit à Alex sans dire laquelle, et se règle avec lui. L'XP se compte maintenant.
6. `python3 outils/verifier.py`, puis régénère l'Atlas (`univers/atlas/generer_carte.py`).

## 2. Déposer

```bash
python3 outils/synchro.py socle univers/atlas/carte.html --campagne <id> --titre "<titre>" \
  --blocs <maitre-du-jeu>/donnees/blocs.json --adresse <adresse de la page> \
  --jusqua-tour <dernier tour reçu> --ouvrir --sortie <dossier temporaire>/socle
python3 outils/synchro.py coffre . --campagne <id> --sortie <dossier temporaire>/coffre
```

Chaque commande écrit `ecritures.json`, la liste des documents et de leurs fichiers. Envoie-les en `set`.
Un document qui existe déjà demande sa version (`ifVersion`), à lire juste avant, dans un fichier pour
`coffre/*`. Supprime un `coffre/*` qui n'est plus dans la liste. Envoie `socle/meta` et `coffre/meta`
après les autres, et **`partie/etat` en dernier** : il remet `main` à `page` et rend la partie jouable.

Si `socle/reprise.image` désigne une image que la page n'a pas, publie-la dans ses fichiers sous le même
nom, en 1300 px de large, ou mets `image` à `null`.

Le premier dépôt du coffre demande l'accord d'Alex : il copie les secrets de `mj/` dans la base privée de
la page. Sans coffre, la page marche, mais son MJ ne tranche aucun mystère.

## Jouer sur l'ordinateur

Reçois au début de la séance, dépose à la fin. Entre les deux, `main` vaut `mac` et la page le dit. Si
Alex reprend sur la page par le bouton prévu, son état d'alors repart de `partie/etat` : dépose donc
avant de fermer.
