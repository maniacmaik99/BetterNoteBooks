# Ausschnitte in Notizen: Design

Datum: 2026-12-23 · Ziel: 1.10 · Status: wartet auf Freigabe

## Warum
Wer in Obsidian ein Handout schreibt (z. B. in Mathe), will eine handschriftliche Erklärung direkt zwischen den getippten Text setzen. Bisher lässt sich nur eine ganze Notizbuchseite einbetten. Künftig geht das auch mit einem markierten Teil der Seite.

## Ziele
- Mit dem Lasso markieren, „In Notiz einbetten“ wählen, in der Notiz einfügen: Dort erscheint genau dieser Ausschnitt.
- Der Ausschnitt bleibt aktuell. Was im Rahmen ergänzt oder korrigiert wird, erscheint nach dem Speichern auch in der Notiz.
- Auf der Notizbuchseite zeigt ein Rahmen, welcher Bereich in der Notiz landet. Rahmen und Inhalt lassen sich gemeinsam verschieben.
- Ein Klick auf den Ausschnitt in der Notiz öffnet das Notizbuch an dieser Stelle.
- Ausschnitte und ganze eingebettete Seiten sind auch im PDF-Export der Notiz zu sehen.
- Die README erklärt ganze Seiten und Ausschnitte in einem gemeinsamen Abschnitt mit neuem GIF.

## Nicht-Ziele
- Sprung von der Handschrift zu einer Notiz. Der Punkt kommt aus der README-Roadmap heraus.
- Allgemeines Gruppieren beliebiger Elemente. Der Rahmen deckt den jetzigen Bedarf. Eine freie Gruppierung bräuchte eigene Regeln für Radierer, Lasso, Kopieren und Verschachtelung und wäre eine eigene Funktion.
- Freihändig geformte Ausschnitte. Der Bereich ist immer ein Rechteck.

## Das darf nicht passieren
- Der Rahmen stört beim Schreiben oder fängt Stifteingaben ab.
- Eine Notiz zeigt nach dem Umsortieren von Seiten still den falschen Inhalt.
- Das Entfernen eines Rahmens löscht Handschrift.

## Ansätze
- **A (gewählt): fester Bereich der Seite.** Änderungen im Bereich erscheinen von selbst in der Notiz. Nachteile: Nachbarschrift im Rechteck ist mit drauf, und verschobener Inhalt verlässt den Bereich. Gegen das Zweite hilft, dass der Rahmen seinen Inhalt mitnimmt.
- B: nur die markierten Striche. Sauber freigestellt, aber später ergänzte Striche fehlen.
- C: als PNG. Funktioniert ohne Plugin, veraltet aber und führt nicht zurück ins Notizbuch.

## Bedienung

### Anlegen
- Die Lasso-Leiste bekommt den Knopf „In Notiz einbetten“. Er steht vor „Einfügen“, damit er seinen Platz behält, wenn „Einfügen“ dazukommt.
- Er legt einen Rahmen um die Auswahl (mit kleinem Rand), kopiert den Einbettungslink und meldet das.
- Gibt es genau diesen Rahmen schon, wird nur dessen Link kopiert.
- Neue Rahmen heißen „Ausschnitt 1“, „Ausschnitt 2“ usw.

### Rahmen auf der Seite
- Dünner gestrichelter Rahmen mit Schildchen (Link-Symbol und Name).
- Bedienbar ist er nur mit dem Lasso. Bei allen anderen Werkzeugen gehen Eingaben durch ihn hindurch.
- Antippen des Schildchens wählt den Ausschnitt aus. Ziehen verschiebt Rahmen und Inhalt zusammen.
- Zum Inhalt gehört alles, dessen Mitte im Rahmen liegt, unabhängig vom Lasso-Filter. Gesperrte Elemente bleiben stehen.
- Die Eckgriffe ändern nur den Bereich, nie die Größe der Schrift. Der Rahmen bleibt auf der Seite und hat eine Mindestgröße.
- Leiste am ausgewählten Rahmen: „Link kopieren“, „Umbenennen“, „Rahmen entfernen“. Beim Entfernen bleibt der Inhalt stehen.
- Verschiebt man Inhalt mit einem normalen Lasso, bleibt der Rahmen stehen.
- Rahmen dürfen sich überlappen.
- Anlegen, Verschieben, Größe ändern, Umbenennen und Entfernen sind je ein Undo-Schritt.

### Schalter
- Im Lasso-Menü: „Ausschnitte immer anzeigen“, standardmäßig an, gilt für alle Notizbücher.
- Aus: Rahmen erscheinen nur, solange das Lasso aktiv ist.
- In Notizen, Seitenvorschau und Notizbuch-Export erscheint der Rahmen nie.

### In der Notiz
- Gezeigt wird der Bereich in Originalgröße, bei wenig Platz verkleinert. Eine feste Breite geht wie bei Bildern: `|300`.
- Papierlinien und -muster werden weggelassen. PDF-Seiten und eigene Bilder als Hintergrund bleiben, weil sie oft der Inhalt sind. Der Untergrund ist weiß, auch im dunklen Design.
- Keine Bildunterschrift, damit das Handout sauber bleibt. Notizbuch und Name stehen im Tooltip.
- Ein Klick öffnet die Seite, scrollt zum Rahmen und hebt ihn kurz hervor.
- Fehlt der Ausschnitt, steht dort „Ausschnitt nicht gefunden“.
- Ganze eingebettete Seiten sehen aus wie bisher.

## Daten und Technik
- Neues optionales Feld `NotebookPage.clips?: { id, name, x, y, width, height }[]` in Seiteneinheiten. Alte Notizbücher bleiben unverändert gültig.
- Link: `![[Notizbuch.bnp#clip-<id>]]`. Die Kennung wird im ganzen Notizbuch gesucht, daher bleibt der Link beim Umsortieren und Umbenennen des Rahmens gültig. `findEmbeddedPage` muss sie vor der Seitenzahl prüfen, sonst würde `clip-12` als Seite 12 gelesen.
- `PageSnapshot`, `commitPageEdit` und `applySnapshot` nehmen `clips` auf. Einträge werden wie Striche nie direkt verändert, sondern ersetzt.
- Eine duplizierte Seite bekommt eigene Kopien mit neuen Kennungen. Bestehende Links zeigen weiter auf das Original.
- „Seite leeren“ lässt Rahmen stehen, damit eine neu geschriebene Erklärung wieder in der Notiz erscheint.
- Beim Laden werden beschädigte Einträge verworfen.
- Der Rahmen liegt als eigene Ebene über der Seite und wird nicht auf die Zeichenfläche gemalt. So kostet er beim Schreiben keine Leistung und gelangt nicht in Exporte.
- `drawWholePage` bekommt einen Ausschnitt und die Option, das Papiermuster wegzulassen. Es entsteht nur eine Fläche in Ausschnittgröße.
- PDF-Export der Notiz: Einbettungen werden heute erst gezeichnet, wenn sie sichtbar sind. **Ungeprüft** ist, ob sie im Export fehlen. Das wird als Erstes in Obsidian getestet; falls ja, wird beim Export sofort gezeichnet.

## Prüfung
- Unit-Tests: Link finden (auch `clip-12`), Undo/Redo, Duplizieren, Umsortieren, Laden beschädigter Daten, Zugehörigkeit zum Rahmen, Zeichnen des Ausschnitts.
- Neue Einträge in `scripts/demo/features.mjs` und Prüfungen in `function-check.mjs`, am Desktop und im Tablet-Modus.
- `ui-check.mjs` deckt Rahmen, Schildchen, beide Leisten und den Schalter ab. Kein Knopf wechselt seinen Platz.
- Der PDF-Export einer Notiz mit einem Ausschnitt und einer ganzen Seite wird angesehen.
- Alle neuen Texte in allen 14 Sprachen.

## README
- „Your handwriting in Markdown notes“ zeigt beides: ganze Seite und Ausschnitt, mit neuem GIF statt `embed.gif`.
- Das GIF wird vor jedem Push gezeigt.

## Dem Umsetzenden überlassen
Farben und Strichstärke des Rahmens, genaue Randbreite und Mindestgröße, Symbole, Aufteilung in Dateien.
