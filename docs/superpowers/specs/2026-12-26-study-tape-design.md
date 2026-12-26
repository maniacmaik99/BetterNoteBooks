# Klebeband zum Lernen (Study Tape): Design

Datum: 2026-12-26 · Ziel: 1.11 · Status: freigegeben am 2026-12-26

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
- Kleben fühlt sich an wie der Textmarker, mit wählbarer Breite.
- Auf zugedecktem Klebeband lässt sich schreiben, zum Beispiel die eigene Antwort. Beim Aufdecken verschwindet sie mit dem Streifen, und der Inhalt darunter erscheint.
- Die Farbe ist so frei wählbar wie die Stiftfarbe. Voreingestellt sind Pastellfarben.
- Das Lasso kann Streifen verschieben, umfärben und löschen. Rückgängig funktioniert.

## Nicht-Ziele
- Karteikarten, Punkte oder Wiederholungspläne.
- Antippen innerhalb einer Obsidian-Notiz.
- Muster auf dem Klebeband.
- Textfelder und Bilder auf dem Klebeband. Sie liegen immer darunter.
- Neugestaltung des Farbmenüs. Sie ist gewünscht, kommt aber später als eigene Aufgabe für alle Werkzeuge.

## Das darf nicht passieren
- Ein Strich, der über einen Streifen geht, deckt ihn auf.
- Eine eingebettete Seite oder ein Export zeigt ungewollt verdeckte Stellen.
- Der Radierer löscht etwas, das man gerade nicht sieht, egal ob unter dem Streifen oder darauf.
- Ein i-Punkt oder Komma beim Schreiben auf dem Streifen deckt ihn auf.
- Knöpfe der Werkzeugleiste wechseln ihren Platz.

## Ansätze

### Aufdecken
- **A (gewählt): Antippen deckt immer auf.** Nichts umzuschalten. Nachteil: Einzelne Punkte brauchen eine Sonderregel (siehe „Auf- und Zudecken“).
- B: eigener Lernmodus. Kein versehentliches Aufdecken, aber jedes Mal ein Knopfdruck.

### Aufbau
- **Eigenes Element auf der Seite (gewählt),** immer über allem anderen.
- Als gewöhnlicher Textmarker-Strich: weniger Arbeit, aber Geschriebenes auf und unter dem Streifen ließe sich nicht trennen, und der Radierer würde Streifen mitlöschen.

## Bedienung

### Kleben
- Neues Werkzeug „Klebeband“ am Ende der Werkzeuggruppe, nach dem Lasso.
- Es zeichnet wie der Textmarker: frei ziehen, der Streifen folgt dem Stift. Kurz halten zieht ihn gerade, wie beim Textmarker.
- Die Breite wird wie bei Stift und Textmarker über die beiden Größenplätze in der Werkzeugleiste gewählt und lässt sich dort anpassen. Das Klebeband merkt sich eigene Größen.
- Streifen sind deckend. Nichts scheint durch.
- Bei „Nur Stift“ kleben Finger nichts, sie scrollen wie gewohnt.

### Farben
- Ist das Klebeband ausgewählt, zeigen die Farbplätze in der Werkzeugleiste die Klebebandfarben statt der Stiftfarben. Kein Knopf wechselt dabei seinen Platz.
- Voreingestellt: Gelb `#FDE9A9`, Rosa `#F8C8DC`, Blau `#BFDDF5`, Mint `#C5EBD0`, Flieder `#DCCEF5`, Pfirsich `#FBD3B6`.
- Eigene Farben lassen sich wie beim Stift hinzufügen und entfernen. Die Liste und die zuletzt gewählte Farbe sind von den Stiftfarben getrennt.

### Auf- und Zudecken
- Antippen wirkt mit jedem Werkzeug und mit Stift, Finger und Maus, auch bei „Nur Stift“.
- Als Antippen zählt kurzes Drücken fast ohne Bewegung. Alles andere ist ein normaler Strich, Scrollen oder langes Drücken.
- Ausnahme: Wer gerade mit dem Stift auf diesem Streifen schreibt, setzt mit einem kurzen Tippen einen Punkt (i-Punkt, Komma). Etwa anderthalb Sekunden nach dem letzten Strich deckt Tippen wieder auf. Finger und Maus decken immer sofort auf.
- Aufgedeckt bleibt der Streifen ganz leicht durchscheinend in seiner Farbe sichtbar. Darauf tippen deckt wieder zu.
- Was aufgedeckt ist, wird nicht gespeichert und ist kein Undo-Schritt. Beim nächsten Öffnen ist alles zugeklebt.
- Hat eine Seite Streifen, steht in ihrer Kopfzeile ein Knopf „Alle aufdecken“. Sind alle offen, heißt er „Alle zudecken“. Dort verschiebt er keine anderen Knöpfe.

### Schreiben und Radieren
Bearbeitet wird immer die Ebene, die man gerade sieht:

| | Streifen zugedeckt | Streifen aufgedeckt |
|---|---|---|
| Zu sehen | der Streifen und was darauf steht | der Inhalt darunter, der Streifen ganz leicht durchscheinend |
| Stift, Textmarker, Formen | schreiben **auf** den Streifen | schreiben auf die Seite **darunter** |
| Radierer | löscht nur, was **auf** dem Streifen steht | löscht nur, was **darunter** steht |

- Geschriebenes auf dem Streifen gehört zum Streifen. Es bleibt erhalten und erscheint beim Zudecken wieder.
- Geht ein Strich über den Rand eines zugedeckten Streifens, wird er dort geteilt wie auf echtem Klebeband: Ein Teil gehört zum Streifen, der Rest zur Seite. Erkannte Formen werden nicht geteilt, bei ihnen entscheidet die Mitte.
- Liegen Streifen übereinander, gilt der oberste zugedeckte.
- Den Streifen selbst entfernt der Radierer nie.

### Bearbeiten
- Das Lasso erfasst Streifen: verschieben, Größe ändern, duplizieren, umfärben, löschen. Was auf dem Streifen steht, geht mit. Bei einer reinen Klebeband-Auswahl bietet „Farbe“ die Klebebandfarben an.
- Der Lasso-Filter bekommt die Zeile „Klebeband“, damit sich Streifen und Inhalt getrennt auswählen lassen.
- Langes Drücken oder Rechtsklick auf einen Streifen bietet Farbe, „Beschriftung löschen“ und Löschen an.
- „Seite leeren“ entfernt auch die Streifen.
- Verschiebt man den Rahmen eines Ausschnitts, gehen Streifen darin mit.

### Export-Fenster des Notizbuchs
- Schalter **„Klebeband mit exportieren“**, bei jedem Öffnen aus.
- Beschreibung: „Aus: PDF und Bilder zeigen den Inhalt unter dem Klebeband. An: Die Stellen bleiben verdeckt, zum Beispiel für ein Übungsblatt.“
- Ohne Klebeband fehlt auch, was auf den Streifen steht. Mit Klebeband sind alle Streifen zu und ihre Beschriftung ist zu sehen, egal was gerade aufgedeckt ist.
- Im exportierten PDF liegt der Streifen nur über dem Inhalt. Der Text darunter kann sich noch markieren lassen. Als Schutz vor Schummeln ist das nicht gedacht.

## Daten und Technik
- Neues optionales Feld `NotebookPage.tapes?: { id, points, width, color, strokes }[]` in Seiteneinheiten. `points` und `width` beschreiben den Streifen wie einen Textmarker-Strich, `strokes` ist das darauf Geschriebene in Seitenkoordinaten. Alte Notizbücher bleiben unverändert gültig, beschädigte Einträge werden beim Laden verworfen.
- `PageSnapshot`, `commitPageEdit` und `applySnapshot` nehmen `tapes` auf. Einträge werden ersetzt, nie direkt verändert. Eine duplizierte Seite bekommt eigene Kopien.
- Welche Streifen offen sind, weiß nur die geöffnete Ansicht.
- `drawWholePage` zeichnet Klebeband nur, wenn der Aufrufer es verlangt. Standard ist ohne, damit Notizen und Exporte nie versehentlich etwas verdecken. Nur die Seitenvorschau und der Export mit Schalter verlangen es.
- Für das Teilen am Rand wird die vorhandene Strichteilung des Präzisionsradierers genutzt, soweit sie passt.
- Die Streifen und ihre Beschriftung liegen auf einer eigenen Ebene über der Zeichenfläche. Auf- und Zudecken zeichnet die Seite nicht neu und bleibt auch ohne Grafikkarte schnell.
- Die Ebene fängt selbst keine Eingaben ab. Ob ein Antippen einen Streifen trifft, entscheidet die Seite beim Loslassen; ein schon begonnener Punkt wird dann verworfen.

## Prüfung
- Unit-Tests: Antippen gegen Strich, jedes Werkzeug, „Nur Stift“, Undo/Redo, Duplizieren, beschädigte Daten, Schreiben und Radieren auf und unter Streifen, Teilen am Rand, i-Punkt gegen Aufdecken, Lasso und Filter.
- Eigene Tests, dass eingebettete Seiten, Ausschnitte, PDF und PNG ohne Klebeband erscheinen und nur der Export mit Schalter es zeigt.
- Neue Einträge in `scripts/demo/features.mjs` und Prüfungen in `function-check.mjs`, am Desktop und im Tablet-Modus, auch mit echtem Finger.
- `ui-check.mjs`: Werkzeugleiste mit dem siebten Werkzeug bei allen Breiten, Farb- und Größenplätze beim Klebeband, Knopf in der Kopfzeile.
- PDF und PNG werden mit und ohne Schalter angesehen, ebenso der PDF-Export einer Obsidian-Notiz.
- Alle neuen Texte in allen 14 Sprachen.

## README
- Neuer Abschnitt mit GIF: Lösung abkleben, Antwort auf den Streifen schreiben, aufdecken und vergleichen. Der Roadmap-Eintrag entfällt.
- Der Text sagt ausdrücklich, dass eingebettete Seiten in Obsidian-Notizen sowie PDF- und Bild-Exporte den Inhalt ohne Klebeband zeigen.
- Das GIF wird vor jedem Hochladen gezeigt.

## Dem Umsetzenden überlassen
Genaue Zeit- und Bewegungsgrenzen fürs Antippen, voreingestellte Breiten, wie stark der aufgedeckte Streifen durchscheint, Symbole, Aufteilung in Dateien.
