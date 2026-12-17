# AUFTRAG-1.4.1.md: Ollama in den KI-Einstellungen (iOS-Auftrag 20)

Version **1.4.1, Build 22** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Server **1.4.0** (Architekt):
`<repo>/docs/API.md`, Zeilen `GET/PUT /ai/config`. Vorbild Web: `<repo>/web/src/pages/settings/Ai.tsx` (Funktion `local`, Ollama-Abschnitt).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests.

Der Server kennt einen vierten KI-Anbieter `ollama`: ein lokales Modell auf einem Mac mini im Heimnetz. Statt eines Schlüssels hat er eine
**Adresse** (`http://<IP>:11434`), die kein Geheimnis ist. `keyHint` ist bei `ollama` die ganze Adresse, nicht „…abcd“. Gesendet wird sie wie
ein Schlüssel: `PUT /ai/config {providers: {ollama: {key: "http://…:11434"}}}`; `null` entfernt sie. Der Server prüft Erreichbarkeit und Modell
(auch bei neuem `model`) und antwortet sonst mit 400 und Text. Die App dekodiert `ollama` schon (Strings), zeigt aber Schlüssel-Texte.

## Teil A: KI-Einstellungen (`AISettingsView`, `AIConfigBody`)
- Für `id == "ollama"` (eine reine Funktion, z. B. `AIConfigBody.isLocal`):
  - Text statt „Schlüssel eingerichtet …“: „Eingerichtet: <Adresse>“ (+ „ (aus der .env auf dem Server)“ bei `source == "env"`), sonst
    „Nicht eingerichtet.“, danach die Erklärung aus dem Web (Heimnetz, kostenlos, was Ollama liest, was über den Ausweich an den nächsten Anbieter
    geht, Mac aus → Ausweich) und die Einrichtung auf dem Mac (`ollama pull <defaultModel>`, „Expose Ollama to the network“, feste IP).
  - Eingabe als normales `TextField` (nicht `SecureField`), Tastatur `.URL`, Platzhalter `http://192.168.1.20:11434`, Titel „Adresse“ bzw.
    „Neue Adresse“. Knopf „Adresse entfernen“, Bestätigungs- und Erfolgstexte mit „Adresse“ statt „Schlüssel“.
  - Hauptanbieter-Auswahl: „(keine Adresse)“ statt „(kein Schlüssel)“.
- Fußnote „Schlüssel werden … gespeichert“ bleibt. Der Bereich Preise im KI-Verbrauch bleibt bei ChatGPT/Gemini (Ollama kostet 0 $, der Server
  meldet für Ollama keinen fehlenden Preis).

## Teil B: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.4.1 (Build 22)** und Server-Version.

## Teil C: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: `isLocal` nur für `ollama`; Text für den eingerichteten Zustand zeigt die volle Adresse (bei Claude weiter „endet auf abcd“);
  Body für Adresse und Entfernen wie bei Schlüsseln. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.4.1-b22/`, letzte drei behalten, Profile wie bisher (4 Geräte).
- `STAND.md` mit „Was Philip testen soll“ (Einstellungen → KI: Abschnitt Ollama mit Adressfeld; nach dem Einrichten am Mac Adresse speichern,
  Hauptanbieter Ollama, „Verbindung testen“), „Neu in 1.4.1“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen, pull, push.
