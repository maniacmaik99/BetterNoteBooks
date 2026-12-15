# Bild-Menü und Bild-Ebene — Design (kleine Änderung)

## Warum
Bilder (Screenshots, Skizzen) sollen sich wie Formen über ein Menü bedienen lassen, auch auf dem Touchscreen ohne Rechtsklick, und ein Bild soll Schrift abdecken können (z. B. eine Lösung verdecken, ein Foto über Notizen legen).

## Ziele
- Langes Drücken auf ein Bild öffnet das Bild-Menü: Sperren/Entsperren, In den Vordergrund / In den Hintergrund, Zuschneiden, Löschen. Rechtsklick zeigt dasselbe Menü.
- Das Menü funktioniert für gesperrte und freie Bilder gleich (unabhängig von der Sperre).
- Ein Bild liegt entweder unter der Schrift (Standard, wie bisher) oder über allem (Schrift, Textmarker, Formen).

## Nicht-Ziele
- Freie Stapelreihenfolge zwischen einzelnen Strichen und Bildern.
- Reihenfolge der Bilder untereinander ändern.

## Ansätze
- **A (gewählt):** Ein Feld pro Bild `layer?: 'front'` (fehlt = unter der Schrift). Bilder im Vordergrund werden nach den Strichen gezeichnet. Wenig Code, kein Mehraufwand beim Schreiben.
- B: Bilder und Striche in einer gemeinsamen Stapelreihenfolge — viel Umbau, langsameres Neuzeichnen, bringt für „drüber oder drunter“ nichts.

## Entscheidungen
- Langes Drücken: ~500 ms ohne Bewegung (gleiche Schwelle wie das Kreismenü).
  - Freies Bild: Stift oder Finger öffnet das Menü; Bewegung vorher = Verschieben wie bisher.
  - Gesperrtes Bild: Finger öffnet das Menü (statt des Kreismenüs); der Stift schreibt weiter darauf (Stift-Halten ist die Formerkennung).
- Vordergrund-Bilder decken überall ab: Seite, Seitenleiste, Einbettungen, PDF-/PNG-Export.
- Was gerade geschrieben wird, ist beim Schreiben sichtbar und liegt danach unter einem Vordergrund-Bild.
- Umschalten der Ebene ist ein Undo-Schritt; alte Notizbücher ändern sich nicht.
