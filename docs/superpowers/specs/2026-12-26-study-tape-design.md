# Klebeband zum Lernen (Study Tape): Design

Datum: 2026-12-26 · Ziel: 1.11 · Status: wartet auf Freigabe

## Warum
Wer mit seinen Notizbuchseiten lernt, will Lösungen, Formeln oder Vokabeln abdecken, sich selbst abfragen und zur Kontrolle aufdecken. Bisher geht das nicht.

## Wo das Klebeband zu sehen ist
Klebeband ist eine Lernhilfe **im Notizbuch**. Außerhalb davon ist der Inhalt immer frei zu lesen.

| Ort | Was man sieht |
|---|---|
| Notizbuchseite (`.bnp`) in Obsidian | das Klebeband; Antippen deckt auf und zu |
| Kleine Seitenvorschau in der Seitenleiste des Notizbuchs | das Klebeband, sonst verrät sie die Lösung |
| Obsidian-Notiz (Markdown), in die eine Notizbuchseite oder ein Ausschnitt eingebettet ist | nur den Inhalt, kein Klebeband |
| PDF-Export einer solchen Obsidian-Notiz | nur den Inhalt, kein Klebeband |
| Export des Notizbuchs als PDF oder als Bild (PNG) | nur den Inhalt; mit dem Schalter im Export-Fenster auch das Klebeband |

## Ziele
- Streifen über alles ziehen: Handschrift, Formen, Textfelder, Bilder und PDF-Seiten.
- Antippen deckt auf, erneutes Antippen deckt zu, ohne vorher etwas umzuschalten.
- Ein Knopf deckt alle Streifen einer Seite auf oder zu.
- Die Farbe ist wählbar. Angeboten werden Pastellfarben.
- Das Lasso kann Streifen verschieben, umfärben und löschen. Rückgängig funktioniert.

## Nicht-Ziele
- Karteikarten, Punkte oder Wiederholungspläne.
- Antippen innerhalb einer Obsidian-Notiz.
- Schräge oder freihändig geformte Streifen, Muster und Beschriftungen.

## Das darf nicht passieren
- Ein Strich, der über einen Streifen geht, deckt ihn auf.
- Eine eingebettete Seite oder ein Export zeigt ungewollt verdeckte Stellen.
- Der Radierer löscht etwas, das man unter einem Streifen gerade nicht sieht.
- Knöpfe der Werkzeugleiste wechseln ihren Platz.

## Ansätze

### Aufdecken
- **A (gewählt): Antippen deckt immer auf.** Nichts umzuschalten. Nachteil: Auf einem Streifen lässt sich kein einzelner Punkt setzen.
- B: eigener Lernmodus. Kein versehentliches Aufdecken, aber jedes Mal ein Knopfdruck.

### Aufbau
- **Eigenes Element auf der Seite (gewählt),** immer über allem anderen.
- Als dicker Textmarker-Strich: weniger Arbeit, aber später Geschriebenes läge darüber, und der Radierer würde Streifen mitlöschen.

## Bedienung

### Kleben
- Neues Werkzeug „Klebeband“ am Ende der Werkzeuggruppe, nach dem Lasso.
- Waagerecht ziehen ergibt einen Streifen in Höhe einer Zeile. Schräg ziehen macht ihn höher, so lassen sich auch ganze Absätze oder Skizzen abdecken.
- Streifen sind deckend. Nichts scheint durch.
- Bei „Nur Stift“ kleben Finger nichts, sie scrollen wie gewohnt.

### Farben
- Das Menü des Werkzeugs bietet sechs Pastellfarben: Gelb `#FDE9A9`, Rosa `#F8C8DC`, Blau `#BFDDF5`, Mint `#C5EBD0`, Flieder `#DCCEF5`, Pfirsich `#FBD3B6`.
- Ein weiterer Knopf öffnet die vorhandene Farbauswahl für eine eigene Farbe.
- Die Klebebandfarbe ist unabhängig von der Stiftfarbe und wird gemerkt.
- Die Stiftfarben in der Werkzeugleiste behalten ihren Platz, sind beim Klebeband aber ausgeblendet.

### Auf- und Zudecken
- Antippen wirkt mit jedem Werkzeug und mit Stift, Finger und Maus, auch bei „Nur Stift“.
- Als Antippen zählt kurzes Drücken fast ohne Bewegung. Alles andere ist ein normaler Strich, Scrollen oder langes Drücken.
- Aufgedeckt bleibt ein blasser Umriss in der Farbe des Streifens. Darauf tippen deckt wieder zu.
- Was aufgedeckt ist, wird nicht gespeichert und ist kein Undo-Schritt. Beim nächsten Öffnen ist alles zugeklebt.
- Hat eine Seite Streifen, steht in ihrer Kopfzeile ein Knopf „Alle aufdecken“. Sind alle offen, heißt er „Alle zudecken“. Dort verschiebt er keine anderen Knöpfe.

### Bearbeiten
- Das Lasso erfasst Streifen: verschieben, Größe ändern, duplizieren, umfärben, löschen. Umfärben in der Lasso-Leiste zeigt bei reinen Klebeband-Auswahlen die Pastellfarben.
- Der Lasso-Filter bekommt die Zeile „Klebeband“, damit sich Streifen und Inhalt getrennt auswählen lassen.
- Langes Drücken oder Rechtsklick auf einen Streifen zeigt Farbe und Löschen.
- Der Radierer entfernt keine Streifen und löscht nichts unter zugedeckten Streifen.
- Schreiben über einen zugedeckten Streifen landet darunter und wird beim Aufdecken sichtbar.
- „Seite leeren“ entfernt auch die Streifen.
- Verschiebt man den Rahmen eines Ausschnitts, gehen Streifen darin mit.

### Export-Fenster des Notizbuchs
- Schalter **„Klebeband mit exportieren“**, bei jedem Öffnen aus.
- Beschreibung: „Aus: PDF und Bilder zeigen den Inhalt unter dem Klebeband. An: Die Stellen bleiben verdeckt, zum Beispiel für ein Übungsblatt.“
- Mit Klebeband sind immer alle Streifen zu, egal was gerade aufgedeckt ist.
- Im exportierten PDF liegt der Streifen nur über dem Inhalt. Der Text darunter kann sich noch markieren lassen. Als Schutz vor Schummeln ist das nicht gedacht.

## Daten und Technik
- Neues optionales Feld `NotebookPage.tapes?: { id, x, y, width, height, color }[]` in Seiteneinheiten. Alte Notizbücher bleiben unverändert gültig, beschädigte Einträge werden beim Laden verworfen.
- `PageSnapshot`, `commitPageEdit` und `applySnapshot` nehmen `tapes` auf. Einträge werden ersetzt, nie direkt verändert. Eine duplizierte Seite bekommt eigene Kopien.
- Welche Streifen offen sind, weiß nur die geöffnete Ansicht.
- `drawWholePage` zeichnet Klebeband nur, wenn der Aufrufer es verlangt. Standard ist ohne, damit Notizen und Exporte nie versehentlich etwas verdecken. Nur die Seitenvorschau und der Export mit Schalter verlangen es.
- Die Streifen liegen auf einer eigenen Ebene über der Zeichenfläche. Auf- und Zudecken zeichnet die Seite nicht neu und bleibt auch ohne Grafikkarte schnell.
- Die Ebene fängt selbst keine Eingaben ab. Ob ein Antippen einen Streifen trifft, entscheidet die Seite beim Loslassen; ein schon begonnener Punkt wird dann verworfen.

## Prüfung
- Unit-Tests: Antippen gegen Strich, jedes Werkzeug, „Nur Stift“, Undo/Redo, Duplizieren, beschädigte Daten, Radierer unter Streifen, Lasso und Filter.
- Eigene Tests, dass eingebettete Seiten, Ausschnitte, PDF und PNG ohne Klebeband erscheinen und nur der Export mit Schalter es zeigt.
- Neue Einträge in `scripts/demo/features.mjs` und Prüfungen in `function-check.mjs`, am Desktop und im Tablet-Modus, auch mit echtem Finger.
- `ui-check.mjs`: Werkzeugleiste mit dem siebten Werkzeug bei allen Breiten, Klebeband-Menü, Knopf in der Kopfzeile.
- PDF und PNG werden mit und ohne Schalter angesehen, ebenso der PDF-Export einer Obsidian-Notiz.
- Alle neuen Texte in allen 14 Sprachen.

## README
- Neuer Abschnitt mit GIF: Lösung abkleben, antippen, alle aufdecken. Der Roadmap-Eintrag entfällt.
- Der Text sagt ausdrücklich, dass eingebettete Seiten in Obsidian-Notizen sowie PDF- und Bild-Exporte den Inhalt ohne Klebeband zeigen.
- Das GIF wird vor jedem Hochladen gezeigt.

## Dem Umsetzenden überlassen
Genaue Zeit- und Bewegungsgrenzen fürs Antippen, Zeilenhöhe des Streifens, Aussehen des Umrisses, Symbole, Aufteilung in Dateien.
