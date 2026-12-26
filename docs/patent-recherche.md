# Patent-Recherche: Überschneidungs-Prüfung „Drehkreuz-Armbändchen"

Stand: 26.12.2026. Analyse der Implementierung auf potenzielle Überschneidungen
mit existierendem Patentschutz (technischer Schutz, **nicht** Markenschutz —
Marken-Check DPMA/EUIPO separat, Ergebnis unten §6).

**Methodik:** Code-Analyse des eigenen Datenflusses (welche technisch
patentrelevanten Schritte praktiziert die App?) + Landscape-Recherche über
Websearch, da alle großen Patentregister automatisierte Zugriffe blocken
(Google Patents XHR: 503-Bot-Sperre; Espacenet/EPO Register: Cloudflare-403;
DEPATISnet: JS-Pflicht; lens.org: Human-Verification; freepatentsonline: 403).

---

## 1. Was die Implementierung technisch tut (Grundlage jeder Überschneidungsbetrachtung)

- **Reine Software-CRUD-App:** React-SPA + FastAPI + SQLite + JWT.
- **Band-Nummern werden manuell eingegeben** (`IssueDialog.jsx` = freies
  Textfeld). Es gibt **kein RFID/NFC-Reading**, keinen Scanner-Code, keine
  Drehkreuz-Steuerung, keine zeitbasierte Abrechnung, keine Zonenkontrolle.
- Das physische Drehkreuz ist **extern** und nicht Teil dieses Repos.
- Das Geo-Feature (PLZ/Ort/Vorwahl-Validierung gegen BNetzA/GeoNames) ist
  reine Datenvalidierung — nicht patentrelevant.

## 2. Gefundene Patentlandschaft (Armband-Eintrittskontrolle)

| Dokument | Titel / Typ | Jurisdiktion | Relevanz für diese App |
|---|---|---|---|
| **US9589396B2** (Martinez, ang. 2011, erteilt 2017) | Zoned admission to performance events; RFID-Armbänder, Zeitzonen | nur USA | Hardware-Systemansprüche; für DE-Betrieb irrelevant |
| **US11107011B2** / US20200202259A1 | Timed event admissions: Handscanner + Armband + Magnet-Schlüssel + Schloss | nur USA | Hardware-System, nicht praktiziert |
| **EP3897275B1** | EP-Familie des obigen („admissions to timed events") | EP-Vertragsstaaten (evtl. DE) | Claims = Hardware-System (Scanner, Schloss, zeitbasierte Abrechnung) — diese App praktiziert keinen dieser Schritte |
| **EP2161701B1** (Mondaine Watch) | Identifikationsband mit Sicherungsverknüpfung zum Träger | EP, ~2028/29 ablaufend | Produktpatent auf das physische Band, nicht auf Software |
| **DE102018132421B4** | Handsender für Zugangsbuchung/Zeiterfassung/Türöffnung (Armband als Bauform) | DE | Hardware-System |
| **DE102014218571B4** | Elektronischer Schlüssel für Zugangssystem mit Armband-Montage | DE | Hardware |
| **DE102016110206A1** | Armband mit NFC-Chip (Position änderbar) | DE | Produkt, nicht Software |
| **DE202020106384U1** | Boarding-System mit RFID (Gebrauchsmuster, 10 Jahre) | DE | Hardware |
| RU240162U1 | RFID-Armband-Erfassungsgerät (Gebrauchsmuster) | nur RU | nicht DE-relevant |
| CN206193852U / CN106296546A | Gefangenenaufsicht per Armband + Herzfrequenz | nur CN | nicht DE-relevant |
| EP3685314B1 (Avery Dennison) | RFID-Armband (Produkt) | EP | Produktpatent auf das Band, nicht auf Ausgabeverwaltung |

## 3. Rechtliche Einordnung

1. **Software an sich ist in Europa nicht patenfähig** (Art. 52 EPG:
   Computerprogramme „als solche" und Geschäftsmethoden sind vom Patentschutz
   ausgeschlossen). Die Architektur dieser App (CRUD, JWT, SQLite, Audit-Log,
   CSV-Export) kann niemandem exklusiv gehören; es existiert auch **kein
   EP/DE-Patent auf „Web-App zur Armband-Ausgabeverwaltung"**.
2. **Territorialität:** US-Patente (US9589396, US11107011) sind für den
   Betrieb in Deutschland/EU irrelevant.
3. **All-Elements-Rule:** Ein Patent wird nur verletzt, wenn **jedes** Merkmal
   eines unabhängigen Anspruchs praktiziert wird. Diese App liest keine Chips
   (manuelle Eingabe), steuert kein Drehkreuz, rechnet nicht zeitbasiert ab →
   sie läuft auf keinen der gefundenen Claims auf.
4. **Gebrauchsmuster (DE):** Es existieren ungeprüfte GM zur
   Zugangskontrolle, deren Claims aber ebenfalls Hardware-Systeme betreffen,
   nicht ein Logging-Frontend.

## 4. Fazit: Risiko niedrig

- Für die **Software selbst** besteht praktisch kein Patentrechts-Problem —
  sie ist europäisch nicht patenfähige Subject Matter und praktiziert keinen
  der gefundenen Hardware-Claims.
- Das eigentliche IP-Risiko liegt **nicht** in der App, sondern in:
  - (a) **Marken** — geprüft: „Armbändchen" frei, „Drehkreuz" nur lebendig in
    irrelevanten Klassen (18/25/35: Leder/Bekleidung/Einzelhandel, nicht
    9/42) → niedriges Risiko.
  - (b) der **physischen RFID-/Drehkreuz-Hardware**, die eingesetzt wird —
    dort kann Lizenzpflicht des Hardware-Herstellers bestehen (dessen Domain,
    nicht die dieser App).
  - (c) **Geschmacksmustern** auf das Aussehen der Armbänder — produziert wird
    keins.

## 5. Ab wann es kritisch würde + Empfehlung

Sobald die App **echte Chip-Auslesung** (RFID-Scanner), **Drehkreuz-Steuerung**
oder **zeitbasierte Abrechnung/Zonenkontrolle** implementiert, werden
EP3897275/US9589396 & Co. relevant — dann ist eine vollständige
Freedom-to-Operate-Analyse Pflicht.

**Einschränkung dieser Prüfung:** Alle Register blocken Bots, deshalb ist das
eine Landscape-Übersicht, **kein rechtsverbindliches FTO-Gutachten**. Für
rechtliche Sicherheit (z. B. vor Expansion oder Investorengespräch) empfiehlt
sich ein Termin bei einem Patentanwalt mit DPMA-/EPO-Recherche.

## 6. Anhang: Marken-Check (abgeschlossen, Kontext)

- **„Armbändchen":** 0 Marken (DPMA + EUIPO via tmdb.eu-Mirror).
- **„Drehkreuz":** 5 DPMA-Einträge, davon 2 lebendig (3020120021638,
  3020110673829) nur in Klassen 18/25/35 — nicht software-relevant
  (Klassen 9/42 frei).
