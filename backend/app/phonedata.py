"""Deutsche Vorwahlen: Referenzliste und Prüfregeln für Telefonnummern.

Die Bundesnetzagentur führt über 5.000 Ortsnetze (Vorwahlbereiche
02–09 inkl. führender Landeskennzahl „0“); die Liste ändert sich mit
jedem Nummernplan-Review. Eine vollständige, immer aktuelle Liste als
Hardcode wäre in der Anwendung daher wartungsintensiv und könnte echte
Nummern abweisen. Die Prüfung ist deshalb bewusst **strukturell**:

* Deutsche Nationalnummer (führende Landeskennzahl „0“ entfernt) mit
  führender Ziffer 2–9 → Ortsnetzbereich, wird akzeptiert (Mindestlänge
  gilt). Sonderbereiche (032 national, 0700 persönlich, 0800 freephone,
  0900 premium) fallen ebenfalls unter 2–9 und werden akzeptiert.
* Führende Ziffer „1“ → muss zu einer Mobilfunk-Familie gehören
  (``DE_MOBILE_PREFIXES``: 015x, 016x, 017x), sonst HTTP 400.
* Mindestlänge: deutsche Nationalnummern brauchen mindestens
  ``PHONE_MIN_NATIONAL_LEN`` Ziffern (Ortskennzahl 2–5 Stellen +
  Teilnehmernummer).

``DE_AREA_CODES`` ist eine **kuratierte Referenzliste** bekannter
deutscher Ortskennzahlen (ohne führende „0“). Sie dient als
Dokumentation bekannter Nummernbereiche und als Grundlage für künftig
verschärfte Prüfung – sie wird bewusst nicht zum harten Abweisen
benutzt, damit keine echte Nummer durch eine unvollständige Liste
durchfällt. Pflegeort für Ergänzungen/Korrekturen: diese Datei.
"""

# Mindestlänge einer deutschen Nationalnummer (ohne Länderkennung +49,
# ohne führende Landeskennzahl „0“): Ortskennzahl (2–5 Ziffern) +
# Teilnehmernummer (mind. 3 Ziffern) → 7 ist die sichere Untergrenze.
# Typische Längen: Festnetz 8–11, Mobilfunk 10–11 Ziffern.
PHONE_MIN_NATIONAL_LEN = 7

# Mobilfunk-Vorwahlbereiche (BNetzA-Nummerierung): der komplette
# Bereich 015, sowie 0160/0162/0163 (Familie „16“) und der komplette
# Bereich 017. Als Präfixe der Nationalnummer (ohne führende „0“).
DE_MOBILE_PREFIXES = ("15", "16", "17")

# Kuratierte Referenzliste bekannter deutscher Ortskennzahlen
# (ONKz ohne führende Landeskennzahl „0“). Bewusst nicht vollständig
# (BNetzA führt >5.000 Ortsnetze); die Prüfung erfolgt strukturell,
# siehe Modul-Dokumentation.
DE_AREA_CODES = frozenset(
    {
        # Berlin / Hamburg / Bremen
        "30",   # Berlin
        "40",   # Hamburg
        "421",  # Bremen
        # Niedersachsen
        "511",  # Hannover
        "521",  # Bielefeld
        "441",  # Oldenburg
        "541",  # Osnabrück
        # Schleswig-Holstein
        "431",  # Kiel
        "451",  # Lübeck
        "461",  # Flensburg
        # Mecklenburg-Vorpommern / Brandenburg / Sachsen / SA / Thüringen
        "381",  # Rostock
        "385",  # Schwerin
        "331",  # Potsdam
        "341",  # Leipzig
        "351",  # Dresden
        "371",  # Chemnitz
        "391",  # Magdeburg
        "345",  # Halle (Saale)
        "361",  # Erfurt
        # NRW
        "211",  # Düsseldorf
        "221",  # Köln
        "201",  # Essen
        "231",  # Dortmund
        "203",  # Duisburg
        "234",  # Bochum
        "202",  # Wuppertal
        "215",  # Krefeld
        "251",  # Münster
        "241",  # Aachen
        "228",  # Bonn
        # Rheinland-Pfalz / Saarland
        "261",  # Koblenz
        "651",  # Trier
        "681",  # Saarbrücken
        "613",  # Mainz
        "611",  # Wiesbaden
        "69",   # Frankfurt am Main
        # Baden-Württemberg
        "711",  # Stuttgart
        "621",  # Mannheim
        "622",  # Heidelberg
        "721",  # Karlsruhe
        "761",  # Freiburg
        # Bayern
        "89",   # München
        "821",  # Augsburg
        "911",  # Nürnberg
        "931",  # Würzburg
        "941",  # Regensburg
        "831",  # Kempten (Allgäu)
    }
)
# Hinweis: Einträge mit „(unsicher…)“ sind harmlos, da die Liste nicht
# zum harten Abweisen verwendet wird; Korrekturen jederzeit hier.
