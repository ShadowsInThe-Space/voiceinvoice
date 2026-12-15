# E-Rechnungen aus dem Desktop

## Eine Rechnung prüfen und herunterladen

1. Eine fiktive Rechnung diktieren, etwa „Rechnung an Musterfalter GmbH, zwei Stunden Beratung zu je achtzig Euro netto, neunzehn Prozent Umsatzsteuer“. Die Vorschau muss 160,00 € netto, 30,40 € Umsatzsteuer und 190,40 € brutto zeigen. Die Angaben prüfen und speichern.
2. Unter **Rechnungen** den Datensatz öffnen und **E-Rechnung exportieren** aufklappen. Die fehlenden Anschriften, Kontakt- und Zahlungsangaben ergänzen. Für isolierte Tests stehen synthetische Eingaben in [fixture.ts](../apps/desktop/tests/export/fixture.ts). Die Käuferreferenz mit dem Auftraggeber abstimmen. Bei öffentlichen Auftraggebern kann eine Leitweg-ID erforderlich sein.
3. Rechnungsnummer, Termine, Einheiten, Steuersatz und Empfänger prüfen. Die Bestätigung gilt für eine reguläre Rechnung (Typ 380). **XRechnung** liefert CII-XML mit der Profilkennung 3.0. **ZUGFeRD** liefert ein PDF/A-3b mit der zugehörigen Datei `factur-x.xml` im Profil EN 16931. Der bisherige PDF-Knopf erzeugt weiterhin ein einfaches PDF.
4. Die erzeugte Originaldatei lokal prüfen und für die gesetzliche Aufbewahrung im vorgesehenen System sichern. Der Download ändert keinen Rechnungsstatus und verschickt nichts. Nach der verbindlichen Freigabe über das Finanzbüro wird auch die fertige Datei mit den ergänzten Angaben lokal im Archiv gespeichert. Vor Versand die endgültige Nummer und die Übereinstimmung mit der Buchhaltung sicherstellen.

Die Erstellung läuft im Browser der Desktop-App. Die Schrift und das sRGB-Profil werden mitgeliefert. Die Anwendung kontaktiert dafür weder einen externen PDF-Dienst noch einen Validator oder ein Sprachmodell. Beide Formate basieren auf derselben geprüften Rechnung. Transkript, interne Notizen und Kundendaten außerhalb der ausgewählten Felder werden nicht übernommen.

## Unterstützter Umfang

Offene Rechnungen und Entwürfe in EUR mit deutschen Adressen, deutscher USt-IdNr. des Ausstellers, SEPA-Überweisung auf eine deutsche IBAN, E-Mail-Adressen als elektronische Adressen, einem Leistungstag und 7 oder 19 % Umsatzsteuer je Position. Die App prüft u. a. Prüfziffern, tatsächliche Kalendertage und alle Centbeträge. Sie verifiziert keine Identitäten oder Bankkonten. Für das PDF wird ein lateinischer Ausschnitt von Noto Sans unter der SIL Open Font License eingebettet. Für Zeichen außerhalb dieses Bereichs steht der XML-Export zur Verfügung.

Die gemeinsame Financial Engine rundet Nettowerte und prozentuale Positionsrabatte kaufmännisch auf Cent. Sie berechnet die Umsatzsteuer einmal auf die Nettosumme jeder Steuergruppe. Im Desktop-Profil stehen Rabatte als eigene negative Zeilen. Der Export bildet sie als negative Menge bei positivem Preis ab. Alte Rechnungen mit abweichenden Beträgen müssen geprüft werden. Der Export verändert sie nicht.

Steuerfreie Umsätze, Reverse Charge, Gutschriften, Abschläge, Skonto und Auslandsfälle sind nicht Teil dieses Profils. Der Export ersetzt weder einen Empfangs- und Archivierungsprozess noch die rechtliche Einzelfallprüfung. Die lokalen Eingabeprüfungen decken einen Teil der Normregeln ab. Die vollständigen externen Regelwerke laufen separat für Testdateien.

## Deutsche B2B-Fristen

Nach den [FAQ des Bundesfinanzministeriums](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) müssen inländische Unternehmen seit 1. Januar 2025 grundsätzlich E-Rechnungen empfangen können. Für betroffene inländische B2B-Umsätze endet die allgemeine Übergangsfrist für das Ausstellen mit Ablauf 2026. Bei höchstens 800.000 € Vorjahresumsatz des Ausstellers reicht sie bis Ende 2027. Sonderregeln gelten etwa für EDI, Kleinunternehmer und Kleinbetragsrechnungen. Der Desktop leitet aus dem Kalenderdatum keine pauschale Pflicht ab.

## Reproduzierbare Prüfung mit synthetischen Daten

Nach `pnpm install --frozen-lockfile` und `pnpm ci:validate` im Repository-Root ausführen. Für die Browserprüfung werden ffmpeg mit flite und libopus, curl, Python 3.10+ und Playwright mit Chromium benötigt. Die isolierte Installation von Playwright vermeidet Änderungen im Workspace.

```bash
fixtures=$(mktemp -d)
tools=$(mktemp -d)
EINVOICE_FIXTURES="$fixtures" pnpm --filter @voiceinvoice/desktop exec vitest run tests/export/einvoice.test.ts
npm install --prefix "$tools" playwright@1.62.1
"$tools/node_modules/.bin/playwright" install chromium --only-shell
(cd apps/desktop && node scripts/prepare-standalone.mjs)
NODE_PATH="$tools/node_modules" python3 -B apps/desktop/scripts/e2e/smoke_voice_multipart.py --with-mcp --export-dir "$fixtures"
```

Die erste Prüfung erzeugt `sample.xml` und `sample.pdf` mit Rabatt und halben Centbeträgen. Die zweite erzeugt `desktop.xml` und `desktop.pdf` aus dem echten Upload mit lokal simulierten Modellen. Zum separaten Prüfen der Dateien unter Linux mit Java 21, unzip und sha256sum die drei offiziellen Artefakte laden. Das Skript kontrolliert vor dem Start deren SHA-256-Summen. Die Dateien werden nur lokal gelesen.

```bash
curl -fLsS https://github.com/itplr-kosit/validator/releases/download/v1.6.3/validator-1.6.3-standalone.jar -o "$tools/validator-1.6.3-standalone.jar"
config=xrechnung-3.0.2-validator-configuration-2026-08-31.zip
curl -fLsS "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/v2026-08-31/$config" -o "$tools/$config"
curl -fLsS https://repo.maven.apache.org/maven2/org/mustangproject/Mustang-CLI/2.27.0/Mustang-CLI-2.27.0.jar -o "$tools/mustang.jar"
apps/desktop/scripts/e2e/validate_einvoice.sh "$tools" "$fixtures/sample"
apps/desktop/scripts/e2e/validate_einvoice.sh "$tools" "$fixtures/desktop"
```

Erwartet werden KoSIT-Akzeptanz, gültiges XML und ein gültiges hybrides PDF mit bestandener PDF/A-3b-Prüfung. Mustang wendet zusätzlich deutsche XRechnung-Regeln auf den EN-16931-Anhang an. Der Hinweis BR-DE-21 zur Profilkennung ist bei diesem ZUGFeRD-Profil zu erwarten. Die vollständigen Berichte liegen neben den Testdateien.
