#!/usr/bin/env python3
"""Échange entre le dossier jdr (Mac) et la page mobile de la partie.

Trois commandes. Aucune n'affiche de contenu : seulement des nombres et des chemins.

  socle     prépare les documents publics à déposer, à partir de l'Atlas généré
            (univers/atlas/carte.html), dont les passages privés sont déjà retirés.
  coffre    prépare les secrets du MJ (campagnes/<nom>/mj/ et blocs « privé »).
  recevoir  transforme les tours joués sur la page en texte pour histoire.md
            et en lignes pour jets.log.

Chaque commande de dépôt écrit un fichier JSON par document et un manifeste
`ecritures.json` : [{"path": "socle/etat", "file_path": "/…/socle__etat.json"}, …].
"""

import argparse
import datetime
import json
import pathlib
import re
import sys

LIMITE = 240 * 1024  # la base refuse un document de plus de 256 Kio


def maintenant():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def octets(objet):
    return len(json.dumps(objet, ensure_ascii=False).encode("utf-8"))


def couper(texte, limite):
    """Coupe un texte en morceaux de moins de `limite` octets, entre deux lignes."""
    morceaux, courant, taille = [], [], 0
    for ligne in texte.splitlines(keepends=True):
        poids = len(json.dumps(ligne, ensure_ascii=False).encode("utf-8"))
        if courant and taille + poids > limite:
            morceaux.append("".join(courant))
            courant, taille = [], 0
        courant.append(ligne)
        taille += poids
    if courant:
        morceaux.append("".join(courant))
    return morceaux or [""]


def ecrire(sortie, documents):
    sortie.mkdir(parents=True, exist_ok=True)
    manifeste = []
    for chemin, donnees in documents.items():
        poids = octets(donnees)
        if poids > LIMITE:
            sys.exit(f"Document trop lourd pour la base : {chemin}, {poids} octets")
        fichier = sortie / (chemin.replace("/", "__") + ".json")
        fichier.write_text(json.dumps(donnees, ensure_ascii=False), encoding="utf-8")
        manifeste.append({"path": chemin, "file_path": str(fichier.resolve()), "octets": poids})
    (sortie / "ecritures.json").write_text(
        json.dumps(manifeste, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(manifeste)} documents, {sum(m['octets'] for m in manifeste)} octets")
    print(f"manifeste : {(sortie / 'ecritures.json').resolve()}")


# --- socle -----------------------------------------------------------------

def lire_atlas(fichier):
    page = pathlib.Path(fichier).read_text(encoding="utf-8")
    debut = page.find("const D = ")
    if debut < 0:
        sys.exit("Données de l'Atlas introuvables dans ce fichier (« const D = »).")
    donnees, _ = json.JSONDecoder().raw_decode(page[debut + len("const D = "):])
    return donnees


def sans_images(md):
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"!\[[^\]]*\]\([^)]*\)", "", md)).strip()


def sections(md, marque="## "):
    """[(titre, corps)] pour chaque titre de ce niveau."""
    parties = re.split(rf"^{re.escape(marque)}(.+)$", md, flags=re.M)
    return [(parties[i].strip(), parties[i + 1].strip()) for i in range(1, len(parties), 2)]


def cases(texte):
    """« ☐☐☑ » → 2 restants sur 3."""
    libres = len(re.findall("[☐□◻]", texte))
    prises = len(re.findall("[☑☒■◼✗✘]", texte))
    return {"reste": libres, "max": libres + prises}


def ressources(etat_md, fiches):
    """Lit le tableau « Ressources » d'etat.md pour ouvrir la fiche vivante."""
    persos, bourse = {}, ""
    bloc = dict(sections(etat_md)).get("Ressources", "")
    for ligne in bloc.splitlines():
        colonnes = [c.strip() for c in ligne.strip().strip("|").split("|")]
        pv = re.search(r"(\d+)\s*/\s*(\d+)", colonnes[1]) if len(colonnes) > 2 else None
        if not pv:
            continue
        nom = re.sub(r"[*_]|\(.*?\)", "", colonnes[0]).strip()
        fiche = next((f for f in fiches if f["nom"].startswith(nom)), None)
        if not fiche:
            continue
        points = re.search(r"points de sorcellerie\s+(\d+)\s*/\s*(\d+)", colonnes[2])
        persos[fiche["id"]] = {
            "nom": nom,
            "pv": int(pv[1]), "pv_max": int(pv[2]), "pv_temp": 0,
            "emplacements": {m[1]: cases(m[2]) for m in
                             re.finditer(r"niv\.?\s*(\d)\s*([☐□◻☑☒■◼✗✘]+)", colonnes[2])},
            "points": {"reste": int(points[1]), "max": int(points[2])} if points else None,
            "inspiration": False, "concentration": "", "etats": [],
        }
        if fiche.get("categorie") == "pj" and len(colonnes) > 3:
            bourse = colonnes[3]
    if not persos:
        sys.exit("Tableau « Ressources » illisible dans etat.md : la fiche vivante serait vide.")
    return persos, bourse


def commande_socle(a):
    atlas = lire_atlas(a.atlas)
    carnet = atlas["carnets"].get(a.campagne)
    if not carnet:
        sys.exit(f"Campagne absente de l'Atlas : {a.campagne}")
    campagne = next((c for c in atlas["campagnes"] if c.get("id") == a.campagne), {})
    gens = [p for p in atlas["annuaire"]["personnages"] if a.campagne in (p.get("campagnes") or [])]

    garder = ("id", "nom", "categorie", "qui", "statut", "recit", "sections", "caracs", "chiffres")
    fiches = []
    for p in gens:
        if p.get("categorie") in ("pj", "compagnon"):
            fiche = {k: p[k] for k in garder if p.get(k)}
            if p.get("portrait"):
                fiche["portrait"] = f"images/{p['id']}.jpg"
            fiches.append(fiche)

    recit = sans_images(carnet.get("recit", ""))
    derniere = sections(carnet["seances"])[-1]
    scenes = sections(derniere[1], "### ")
    chapitre = sections(recit)[-1]
    fin = re.split(r"^---$", chapitre[1], flags=re.M)[-1].strip()
    scene = re.sub(r"^Scène \d+ — |\s*\*\(.*?\)\*", "", scenes[-1][0]) if scenes else chapitre[0]
    image = next((i["src"] for i in reversed(carnet.get("album") or []) if i["scene"] == scene), None)
    date = re.sub(r"\s*\((.*?)\)", r", \1", campagne.get("date_db") or atlas["meta"].get("date_db", ""))

    documents = {
        "socle/meta": {
            "campagne": a.campagne,
            "titre": campagne.get("nom") or campagne.get("titre") or a.titre or a.campagne,
            "depose_le": maintenant(), "atlas_du": atlas["meta"].get("mis_a_jour", ""),
            "date_db": date, "jusqua_tour": a.jusqua_tour, "adresse": a.adresse,
        },
        "socle/reprise": {
            "seance": derniere[0], "scene": scene, "texte": fin,
            "image": f"images/{pathlib.PurePosixPath(image).name}" if image else None,
        },
        "socle/etat": {"md": carnet["etat"]},
        "socle/table": {"md": carnet.get("table", "")},
        "socle/monde": {"md": carnet.get("monde", "")},
        "socle/seance": {"titre": derniere[0], "md": derniere[1]},
        "socle/recit": {"md": recit},
        "socle/fiches": {"persos": fiches},
        "socle/gens": {"liste": [{k: p.get(k) or "" for k in ("id", "nom", "qui", "statut", "on_sait")}
                                 for p in gens]},
    }
    if a.blocs:
        blocs = json.loads(pathlib.Path(a.blocs).read_text(encoding="utf-8"))
        documents["socle/blocs"] = {"blocs": blocs.get("blocs", blocs)}
    if a.ouvrir:
        persos, bourse = ressources(carnet["etat"], fiches)
        documents["partie/etat"] = {
            "main": "page", "tour": a.jusqua_tour, "scene": scene, "tempo": "ouverte",
            "date_db": date,
            "presents": [], "persos": persos, "bourse": bourse, "objets": [],
            "memoire": [], "fils": [], "a_verifier": [], "a_compter": [], "arbitrages": [],
            "notes_mj": "", "maj_le": maintenant(),
        }
    ecrire(pathlib.Path(a.sortie), documents)


# --- coffre ----------------------------------------------------------------

def commande_coffre(a):
    base = pathlib.Path(a.jdr) / "campagnes" / a.campagne
    if not (base / "mj").is_dir():
        sys.exit(f"Dossier introuvable : {base / 'mj'}")
    documents, ordre = {}, 0

    def deposer(genre, identifiant, texte):
        nonlocal ordre
        if not texte.strip():
            return
        for i, morceau in enumerate(couper(texte, 200 * 1024)):
            suffixe = f"-{i + 1}" if i else ""
            documents[f"coffre/{genre}-{identifiant}{suffixe}"] = {
                "genre": genre, "id": identifiant, "ordre": ordre, "md": morceau}
            ordre += 1

    propre = lambda nom: re.sub(r"[^a-z0-9-]+", "-", nom.lower()).strip("-") or "doc"
    for genre in ("verites", "preparation"):
        fichier = base / "mj" / f"{genre}.md"
        if fichier.exists():
            deposer(genre, "mj", fichier.read_text(encoding="utf-8"))
        else:
            print(f"attention : {genre}.md absent")
    for i, fichier in enumerate(a.avec or []):
        deposer("verites", f"univers-{i + 1}", pathlib.Path(fichier).read_text(encoding="utf-8"))
    for fichier in sorted((base / "mj" / "pnj").glob("*.md")):
        deposer("pnj", propre(fichier.stem), fichier.read_text(encoding="utf-8"))
    if (base / "mj" / "reserve.md").exists():
        deposer("reserve", "mj", (base / "mj" / "reserve.md").read_text(encoding="utf-8"))

    # Les blocs privés des fichiers publics : l'Atlas les retire, le MJ en a besoin.
    prives = []
    for fichier in [base / "etat.md", *sorted((base / "personnages").glob("*.md"))]:
        if fichier.exists():
            texte = fichier.read_text(encoding="utf-8")
            for m in re.finditer(r"<!--\s*privé\s*:\s*(.*?)-->(.*?)<!--\s*/privé\s*-->", texte, re.S):
                prives.append(f"## {fichier.stem}, connu de {m[1].strip()} seul\n{m[2].strip()}")
    deposer("prives", "mj", "\n\n".join(prives))

    if not documents:
        sys.exit("Rien à déposer.")
    documents["coffre/meta"] = {"genre": "meta", "depose_le": maintenant(), "documents": len(documents)}
    ecrire(pathlib.Path(a.sortie), documents)


# --- recevoir --------------------------------------------------------------

def lire_tours(fichier):
    """Accepte une ligne JSON par document, un tableau, ou une réponse enveloppée."""
    texte = pathlib.Path(fichier).read_text(encoding="utf-8")
    trouves = []

    def ranger(objet):
        if isinstance(objet, list):
            for o in objet:
                ranger(o)
        elif isinstance(objet, dict):
            if isinstance(objet.get("data"), dict) and "n" in objet["data"]:
                trouves.append(objet["data"])
            elif "n" in objet and "echanges" in objet:
                trouves.append(objet)
            else:
                for v in objet.values():
                    if isinstance(v, (list, dict)):
                        ranger(v)

    try:
        ranger(json.loads(texte))
    except json.JSONDecodeError:
        for ligne in texte.splitlines():
            if ligne.strip()[:1] in "[{" and ligne.strip():
                try:
                    ranger(json.loads(ligne))
                except json.JSONDecodeError:
                    sys.exit("Ligne JSON illisible dans le fichier des tours : rien n'a été écrit.")
    return sorted({t["n"]: t for t in trouves}.values(), key=lambda t: t["n"])


def ligne_jet(jet):
    nom = " — ".join(x for x in (jet.get("qui"), jet.get("quoi")) if x)
    if jet.get("dd") is not None:
        nom += f", {'CA' if jet.get('type') == 'attaque' else 'DD'} {jet['dd']}"
    marque = f"   ⟵ {jet['naturel']} NATUREL" if jet.get("naturel") in (1, 20) else ""
    return f"{'[SECRET] ' if jet.get('secret') else ''}{nom} : {jet.get('total')}   ({jet.get('detail')}){marque}"


def commande_recevoir(a):
    tous = [t for t in lire_tours(a.tours) if t["n"] > a.depuis]
    tours = [t for t in tous if t.get("statut") == "fait"]
    if not tours:
        sys.exit("Aucun tour terminé à ramener.")
    recit, journal = [f"<!-- Joué sur la page mobile, tours {tours[0]['n']} à {tours[-1]['n']} -->"], []
    listes = {"memoire": [], "fils": [], "a_verifier": [], "a_compter": [], "arbitrages": []}
    for t in tours:
        recit.append(f"### Tour {t['n']} · {t.get('scene', '')}\n\n**{a.joueur}** : {t['action']}")
        for e in t.get("echanges", []):
            if e.get("recit"):
                recit.append(e["recit"])
            for jet in e.get("jets", []):
                if jet.get("total") is None:
                    continue
                horodatage = str(jet.get("lance_le", ""))[:19].replace("T", " ")
                journal.append(f"{horodatage}  {ligne_jet(jet)}")
                if not jet.get("secret"):
                    recit.append(f"*{ligne_jet(jet)}*")
        for cle, valeurs in listes.items():
            valeurs += [f"- {v} *(tour {t['n']})*" for v in (t.get("maj") or {}).get(cle, [])]
    titres = {"memoire": "Faits établis", "fils": "Fils ouverts par le joueur",
              "a_verifier": "Inventé sans les vérités du MJ : à vérifier avant de le tenir pour canon",
              "a_compter": "XP à compter", "arbitrages": "Arbitrages de table"}
    for cle, valeurs in listes.items():
        if valeurs:
            recit.append(f"### {titres[cle]}\n\n" + "\n".join(valeurs))
    sortie = pathlib.Path(a.sortie)
    sortie.mkdir(parents=True, exist_ok=True)
    (sortie / "tours-mobiles.md").write_text("\n\n".join(recit) + "\n", encoding="utf-8")
    (sortie / "jets-mobiles.log").write_text("".join(l + "\n" for l in journal), encoding="utf-8")
    print(f"{len(tours)} tours terminés, {len(journal)} jets, "
          f"{len(tous) - len(tours)} tours annulés ou inachevés laissés de côté")
    print(f"dernier tour reçu : {tours[-1]['n']}")
    # Les notes du MJ ne s'affichent pas : elles vont dans un fichier à part, à ranger dans mj/.
    notes = [(t["n"], (t.get("maj") or {}).get("notes_mj")) for t in tours]
    notes = [n for n in notes if n[1]]
    if notes:
        (sortie / "mj-notes-mobiles.md").write_text(
            "\n\n".join(f"### Tour {n}\n\n{texte}" for n, texte in notes) + "\n", encoding="utf-8")
        print("notes du MJ : mj-notes-mobiles.md, à ne pas afficher devant le joueur")
    print(f"écrits dans : {sortie.resolve()}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="commande", required=True)
    x = s.add_parser("socle")
    x.add_argument("atlas")
    x.add_argument("--campagne", required=True)
    x.add_argument("--titre")
    x.add_argument("--blocs", help="donnees/blocs.json de maitre-du-jeu")
    x.add_argument("--jusqua-tour", type=int, default=0, help="dernier tour mobile déjà versé dans le dossier")
    x.add_argument("--adresse", default="", help="adresse de la page mobile")
    x.add_argument("--ouvrir", action="store_true", help="prépare aussi partie/etat, la fiche vivante")
    x.add_argument("--sortie", required=True)
    x.set_defaults(f=commande_socle)
    x = s.add_parser("coffre")
    x.add_argument("jdr")
    x.add_argument("--campagne", required=True)
    x.add_argument("--avec", nargs="*", help="autres fichiers de vérités à joindre")
    x.add_argument("--sortie", required=True)
    x.set_defaults(f=commande_coffre)
    x = s.add_parser("recevoir")
    x.add_argument("tours")
    x.add_argument("--depuis", type=int, default=0)
    x.add_argument("--joueur", default="Joueur", help="nom du personnage joueur")
    x.add_argument("--sortie", required=True)
    x.set_defaults(f=commande_recevoir)
    a = p.parse_args()
    a.f(a)


if __name__ == "__main__":
    main()
