# Reisebuch REST-API

Basis-URL: `http://<server>:8080/api` · JSON · Feldnamen in camelCase.
Die Web-App und die geplante iOS-App nutzen ausschließlich diese API.

## Authentifizierung

Alle Endpunkte außer `GET /health`, `GET|POST /setup` und `POST /auth/login` erwarten:

```
Authorization: Bearer <token>
```

Tokens laufen nicht ab. Sie werden bei `POST /auth/logout` oder einem Passwortwechsel ungültig.
Pro Gerät ein Token (`deviceName` beim Login).

Eigene Anmeldungen (seit 1.8.0, jeder Benutzer nur seine):
- `GET /me/tokens` → `[{id, deviceName, createdAt, lastUsedAt, current}]` (`id` = 16 Zeichen, nie das Token)
- `POST /me/tokens` `{name}` → 201 `{id, deviceName, token}`: Zugang für ein Programm, Token nur in dieser Antwort, gleiche Rechte wie der Benutzer
- `DELETE /me/tokens/:id` → 204 (abmelden)

Fehler: `{"error": "Meldung", "issues": [{"path": "startLocal", "message": "…"}]}` mit passendem
HTTP-Status (400 Validierung, 401 nicht angemeldet, 403 keine Berechtigung, 404, 409 Konflikt, 413 Datei zu groß).

## Zeiten & Zeitzonen

- Zeitpunkte von Einträgen sind **lokale Zeit + IANA-Zeitzone**: `startLocal: "2027-05-08T09:40"`,
  `startTz: "Europe/Zurich"`. Nur ein Datum ist ebenfalls erlaubt: `"2027-05-08"`.
- Fehlt die Zeitzone, gilt die Zeitzone des verknüpften Kreuzfahrt-Tages, sonst `DEFAULT_TZ` des Servers.
- Hafenzeiten (`arrival`, `departure`, `allAboard`) sind `HH:MM` in der `timezone` des Tages.

## Endpunkte

### Persönliche Einstellungen

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/me/settings` | `{pace: {enabled, factor, extraMinutes}}` des angemeldeten Benutzers |
| PATCH | `/me/settings` | Teil-Update, z. B. `{pace: {enabled: true, factor: 1.5}}`. `factor` 1 bis 4, `extraMinutes` 0 bis 120 |

Seit 1.6.0 außerdem: `homeCurrency` (eigene Währung für die ungefähre Kostensumme, `null` = aus), `nationality` (Staatsangehörigkeit für die
Einreise-Prüfung, Freitext, `null`), `notifications.autoReview` (automatische KI-Prüfung 7 Tage und 1 Tag vorher, Standard `true`).

`pace` (persönlicher Zeitbedarf): Jede empfohlene Mindestzeit des Puffer-Checks wird mit `factor` multipliziert, um `extraMinutes` verlängert und auf 5 Minuten aufgerundet. Die Einstellung gilt pro Benutzer; die Timeline des jeweiligen Aufrufers enthält `pace` (oder `null`).

### HTTPS-Zertifikat für das iPhone

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/certificate/info` | angemeldet | `{present, subject, validFrom, validTo, daysLeft, altNames[], fingerprint}` |
| GET | `/certificate` | **öffentlich** | Zertifikat als `bordbuch.crt` (DER, `application/x-x509-ca-cert`, iOS bietet die Installation an); `?format=pem` liefert PEM |
| PUT | `/certificate` | Admin | `{pem}`. Nur ein Zertifikat; privater Schlüssel, Unlesbares und Abgelaufenes werden abgelehnt (400) |
| DELETE | `/certificate` | Admin | entfernt das Zertifikat aus Reisebuch (Syno und Geräte bleiben unberührt) |

Der Download ist öffentlich, weil Safari einen Link ohne das Token der App öffnet. Es ist ein öffentliches Zertifikat.

### Benachrichtigungen (Web Push)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/push/key` | `{publicKey}`, der öffentliche VAPID-Schlüssel für `pushManager.subscribe` |
| POST | `/push/subscribe` | `{endpoint, keys: {p256dh, auth}, deviceName?}`. Nur Endpunkte von Apple, Google, Mozilla und Microsoft (HTTPS) werden akzeptiert; ein Gerät gehört genau einem Benutzer |
| DELETE | `/push/subscribe` | `{endpoint}`, meldet ein eigenes Gerät ab |
| GET | `/push/status` | angemeldete Geräte des Benutzers: `{devices: [{deviceName, createdAt, kind: web\|app}]}` |
| POST | `/push/test` | Testnachricht an alle eigenen Geräte (Browser und iPhone-App), Antwort `{results: [{deviceName, kind, ok, error}]}` |
| GET | `/push/apns` | `{enabled}`: ob der Server an die iPhone-App senden kann (APNs-Schlüssel eingerichtet) |
| POST | `/push/apns` | `{token, deviceName?}` meldet die iPhone-App an. `token` = Geräte-Token von APNs als Hex-Text (64 bis 200 Zeichen). Ein Token gehört genau einem Benutzer (neu anmelden verschiebt es). 409 ohne APNs-Schlüssel |
| DELETE | `/push/apns` | `{token}`, meldet das eigene Gerät ab (z. B. beim Abmelden in der App) |

**iPhone-App (APNs):** Dieselben Erinnerungen, Gate-Änderungen und Testnachrichten wie beim Web-Push gehen auch an angemeldete iPhone-Apps.
Es gelten dieselben Einstellungen unter `notifications` (insbesondere `enabled`). Inhalt: `aps.alert` mit `title` und `body`, `sound: default`,
dazu `url` (z. B. `/trips/<id>`), die die App zum Öffnen der Reise nutzt. Gültig 15 Minuten (`apns-expiration`); ein Token, das Apple als
ungültig meldet (410, `BadDeviceToken`, `Unregistered`), wird gelöscht. Mitteilungen zu einem Dokument (Analyse im Hintergrund fertig, siehe
„Dokument-Analyse“) tragen zusätzlich `documentId`; die App öffnet dann die Vorschläge dieses Dokuments.

Einstellungen unter `GET|PATCH /me/settings` → `notifications`: `enabled`, `boarding`/`boardingLead` (Minuten, Standard 60), `excursion`/`excursionLead` (45),
`transport`/`transportLead` (90), `flightLead` (180). Der Server prüft alle 30 Sekunden, welche Erinnerungen fällig sind, und sendet sie einmal
je Ereignis (Tabelle `push_log`). Fällig heißt: Zeitpunkt = Ereignis minus Vorlauf, höchstens 5 Minuten zurück und das Ereignis liegt noch
in der Zukunft. Der Vorlauf ist der eingestellte, verlängert um den persönlichen Zeitbedarf (`pace`). Nachrichtenform:
`{title, body, url, tag}`; `url` öffnet die Reise.

### System & Konto
| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/health` | `{ok, version}` |
| GET | `/setup` | `{needsSetup}`: true, solange kein Benutzer existiert |
| POST | `/setup` | `{username, displayName, password}` → `{user, token}` (erstes Admin-Konto) |
| POST | `/auth/login` | `{username, password, deviceName?}` → `{user, token}` |
| POST | `/auth/logout` | aktuelles Token löschen |
| GET | `/me` | aktueller Benutzer |
| PATCH | `/me` | `{displayName?, currentPassword?, newPassword?}` |
| GET | `/users` | alle Familienmitglieder (für das Teilen) |
| POST | `/users` | *Admin:* `{username, displayName, password, isAdmin?}` |
| POST | `/users/:id/password` | *Admin:* `{password}` |
| DELETE | `/users/:id` | *Admin:* Reisen, die nur diesem Benutzer gehören, gehen an den Admin über |

### Reisen
| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips` | – | eigene Reisen inkl. `role`, `effectiveStartDate/EndDate`, `ships[]`, `memberCount`, `updatedAt`, `archived`, `archivedAt` (alle Reisen, auch archivierte; Clients blenden archivierte aus) |
| POST | `/trips` | – | `{title, kind?, startDate?, endDate?, notes?, color?}` → `TripDetail`. `kind`: `cruise` (Standard), `city` (Städtetrip/Urlaub) oder `roundtrip` (Rundreise). Mit `PATCH /trips/:id` änderbar. Das Anlegen einer Kreuzfahrt setzt `kind` auf `cruise`; zwei Stationen aus einem Dokument machen aus `city` eine `roundtrip` |
| GET | `/trips/:id` | viewer | `TripDetail` = `{trip, role, archived, members[], cruises[] (inkl. days[]), items[], attachments[]}` |
| PUT / DELETE | `/trips/:id/archive` | viewer | Reise **für mich** archivieren bzw. zurückholen (seit 0.18.0). Andere Mitglieder sehen sie weiter |
| POST | `/trips/archive` | viewer | `{tripIds: [...], archived?: true}` mehrere auf einmal (alle müssen eigene Reisen sein, sonst 404) |
| PATCH | `/trips/:id` | editor | Teil-Update |
| DELETE | `/trips/:id` | owner | inkl. Dokumente |
| GET | `/trips/:id/timeline` | viewer | Phasen + Puffer-Warnungen (siehe unten) |
| GET | `/trips/:id/costs` | viewer | Kostenübersicht (siehe „Kosten“ unten) |
| PUT | `/trips/:id/members/:userId` | owner | `{role: owner\|editor\|viewer}`, fügt hinzu oder ändert |
| DELETE | `/trips/:id/members/:userId` | owner / selbst | entfernen bzw. Reise verlassen |

**Archiv:** je Mitglied. Eine archivierte Reise erscheint in der Liste mit `archived: true`, löst für diese Person keine Erinnerungen und keinen Sperrbildschirm aus und soll in der App nicht offline vorgehalten werden. Gelöscht wird nichts.
**Automatisch (seit 1.3.0):** Einstellung `autoArchive` in `/me/settings` (Standard `true`). Am Tag nach dem letzten Reisetag (Standard-Zeitzone)
archiviert der Server die Reise für jedes Mitglied mit `autoArchive`, je Mitglied nur einmal. Wer eine vergangene Reise zurückholt (`DELETE …/archive`),
behält sie; eine noch kommende, zurückgeholte Reise wird nach ihrem Ende trotzdem archiviert. Reisen ohne Datum bleiben.

**Sync:** `trip.updatedAt` ändert sich bei jeder Änderung an der Reise, ihren Einträgen,
Kreuzfahrten, Dokumenten oder Mitgliedern. Clients vergleichen `GET /trips` mit ihrem Cache und
laden nur geänderte Reisen neu.

### Kreuzfahrten
| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/trips/:id/cruises` | `{shipName, cruiseLine?, cabin?, bookingRef?, notes?, cost?, currency?, paymentStatus?, paidAmount?, dueDate?, days?: CruiseDay[]}` (Preis und Zahlung wie bei Einträgen, siehe „Kosten“) |
| PATCH | `/cruises/:id` | Teil-Update der Schiffsdaten |
| DELETE | `/cruises/:id` | inkl. Tage; Einträge bleiben erhalten, die Verknüpfung wird entfernt |
| POST | `/cruises/:id/days` | Tag hinzufügen |
| PATCH | `/cruise-days/:id` | Tag ändern |
| DELETE | `/cruise-days/:id` | Tag löschen |

`CruiseDay`: `{date, kind: embarkation|port|sea|disembarkation, portName?, country?, timezone?, arrival?, departure?, allAboard?, tender, shipOffset?, notes?}`.
`shipOffset` (seit 0.19.0): Bordzeit minus Ortszeit in Minuten (Vielfache von 15, `null` = gleich). Alle Zeiten des Tages bleiben **Ortszeit**; Clients zeigen zusätzlich die Bordzeit (`allAboard + shipOffset`). Der Puffer-Check meldet einen Hinweis `ship_time`, die Erinnerung „Alle an Bord“ nennt beide Zeiten, der Sperrbildschirm zeigt `place: "Bordzeit 18:30"`
Bei `disembarkation` bedeutet `departure` „von Bord bis“.

### Einträge
| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/trips/:id/items` | neuer Eintrag |
| PATCH | `/items/:id` | Teil-Update (wird mit dem bestehenden Eintrag zusammengeführt und komplett validiert) |
| DELETE | `/items/:id` | inkl. angehängter Dokumente |
| POST | `/trips/:id/items/delete` | `{ids: string[]}` löscht mehrere Einträge (z. B. einen ganzen Abschnitt) in einer Transaktion; 204 |

`Item`:
```json
{
  "type": "flight | train | bus | ferry | transfer | car_rental | parking | hotel | stop | activity | excursion | restaurant | note",
  "title": "Zürich → Rom",
  "startLocal": "2027-05-08T09:40", "startTz": "Europe/Zurich",
  "endLocal": "2027-05-08T11:15",   "endTz": "Europe/Rome",
  "location": null, "confirmation": "K7XQ2P", "provider": "SWISS",
  "cost": 189.0, "currency": "CHF",
  "paymentStatus": "deposit", "paidAmount": 50.0, "dueDate": "2027-04-01",
  "notes": null,
  "cruiseDayId": null,
  "details": { "flightNumber": "LX 1726", "from": "ZRH", "to": "FCO", "seat": "12A" }
}
```
`infos` (Eintrag, Kreuzfahrt-Tag und Kreuzfahrt): Liste `{label, value, kind: phone|emergency|email|link|text, source: user|document|ai}`, höchstens 30. `source: "ai"` markiert Angaben aus dem allgemeinen Wissen der KI (z. B. Notrufnummer eines Landes), die der Nutzer prüfen soll. Beim Aktualisieren aus einem Dokument werden Infos zusammengeführt, gleiche Bezeichnung mit gleicher Nummer wird nicht doppelt angelegt.

Übliche `details`: Flug `airline, flightNumber, from, to, terminal, seat` · Zug `trainNumber, from, to, seat` ·
Transfer `mode, from, to, phone` · Hotel `room, phone, breakfast` · Parkplatz `lot, plate, shuttle` (Beginn = Einfahrt, Ende = Ausfahrt) · Ausflug `bookedVia: "ship"|"private", meetingPoint`.

### Dokumente
| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/trips/:id/attachments?itemId=` | `multipart/form-data` mit Feld `file` |
| GET | `/attachments/:id[?download=1]` | Datei (inline bzw. als Download) |
| PATCH | `/attachments/:id` | `{filename?, itemIds?, itemId?}`. `itemIds` (seit 1.5.0): alle Einträge des Dokuments, der erste ist der Haupteintrag; `[]` = ganze Reise. `itemId` allein (ältere Clients) setzt genau einen Eintrag |
| DELETE | `/attachments/:id` | |

`Attachment`: `{id, tripId, itemId, itemIds[], filename, mime, size, createdAt, analysisStatus, analysisError, autoApplied}`. **Seit 1.5.0** gehört ein
Dokument zu beliebig vielen Einträgen (`itemIds`, Haupteintrag zuerst und zusätzlich als `itemId`). Wird ein Eintrag gelöscht, bleibt ein Dokument, das noch
zu einem anderen Eintrag gehört, und wechselt dorthin; sonst geht es mit dem Eintrag. `autoApplied`: `{at, itemCount}` solange ein automatisches
Übernehmen rückgängig gemacht werden kann, sonst `null`.

### Dokument-Analyse (KI)

Setzt einen KI-Schlüssel voraus (Claude, ChatGPT oder Gemini) oder die Adresse eines Ollama im Heimnetz (Einstellungen oder `.env`). `GET /ai/status` zeigt, ob sie aktiv ist.

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/ai/status` | – | `{enabled, model, providers[], research, review, placeLookup}`. `model` = Anbieter und Modell, die zuletzt geantwortet haben, z. B. `Claude (claude-opus-5-5)`; `providers` = Reihenfolge der Anbieter (`["Claude", "ChatGPT"]`) |
| POST | `/ai/check` | Admin | Testet jeden eingerichteten Anbieter: `{ok, model, results: [{id, label, model, ok, error}]}`; 502 mit allen Gründen, wenn keiner geht |
| GET | `/ai/config` | Admin | `{configurable, primary, fallback, providers: [{id: anthropic\|openai\|gemini\|ollama, label, configured, source: settings\|env\|null, keyHint: "…abcd", model, defaultModel}], active: [{id, label, model}]}`. Schlüssel werden nie ausgeliefert; bei `ollama` ist `keyHint` die Adresse (kein Geheimnis) |
| PUT | `/ai/config` | Admin | `{primary?, fallback?, providers?: {anthropic?\|openai?\|gemini?\|ollama?: {key?: string\|null, model?: string\|null}}}`. Bei `ollama` ist `key` die Adresse `http://<IP>:11434`; geprüft werden Erreichbarkeit und installiertes Modell (auch bei neuem `model`). Ollama hat keine Websuche und liest PDFs als Text; was es nicht kann, geht über den Ausweich an den nächsten Anbieter. Ein neuer `key` wird vorher getestet (400 mit Grund, nichts gespeichert); `null` entfernt den Schlüssel aus den Einstellungen (ein `.env`-Schlüssel gilt dann wieder); `model` leer = Standard. Gilt sofort. Antwort wie `GET` |
| POST | `/trips/:id/documents?itemId=` | editor | `multipart/form-data` (Feld `file`), speichert und analysiert. Antwort: `{attachment, aiEnabled, analyzable}`; die Anfrage dauert bis zum Ende der Analyse (bis ca. 1 Minute). Mit `&background=1` (bzw. `?background=1`) antwortet der Server sofort mit **202** und `analysisStatus: "pending"`, wertet im Hintergrund aus und schickt dem Hochladenden danach eine Mitteilung („📄 Dokument gelesen: n Vorschläge zum Prüfen“ bzw. „nicht gelesen“ mit Grund; `url` = Reise, `documentId`), sofern `notifications.enabled`. Für die Teilen-Erweiterung der iPhone-App. Ist die Datei nicht analysierbar oder die KI aus: 201 wie ohne den Schalter |
| POST | `/trips/:id/documents/group` | editor | `{attachmentIds: [2..10]}` bereits hochgeladener Dateien (über `POST /trips/:id/attachments`) als **eine** Unterlage auswerten. Die erste ID führt: sie trägt die Vorschläge, die übrigen haben `analysisStatus: "grouped"`, folgen beim Übernehmen oder Verwerfen und erscheinen nicht im Posteingang. Antwort `{attachment, memberIds}`. Mit `?background=1` sofort **202**, Auswertung im Hintergrund und Mitteilung wie beim einzelnen Hochladen |
| POST | `/attachments/:id/analyze` | editor | Analyse erneut starten (bei einer Gruppe weiterhin mit allen Dateien) |
| GET | `/attachments/:id/analysis` | viewer | Vorschläge: `{status, attachment, documentKind, summary, warnings, items[], cruise, research}` |
| GET | `/attachments/:id/research` | viewer | Stand der optionalen Web-Recherche: `{research: null | {status: pending/done/failed, summary, suggestions[], error}}` |
| POST | `/attachments/:id/research` | editor | Startet die Recherche im Hintergrund (202). Body optional: `{mode: "gaps"\|"route", url?}`. `gaps` sucht Lücken (Routen, Zeiten, Telefonnummern), `route` den Reiseverlauf der Kreuzfahrt (Vorschlag mit `route.days[]`). `url` ist eine Seite, die die KI zuerst liest (nur http/https). Ergebnisse stehen mit Quellen in `suggestions[]`, `diagnostics` zeigt Suchanfragen, gelesene Seiten und verworfene Funde. Nichts wird ohne Annahme übernommen. Zum Abfragen `GET` wiederholen |
| POST | `/attachments/:id/research/accept` | editor | `{ids: [...]}` übernimmt Vorschläge in die Analyse (füllt nur Lücken, Infos mit `source: "web"`, Quelle in den Notizen). Danach ganz normal `apply` |
| POST | `/attachments/:id/research/dismiss` | editor | Verwirft die Recherche |
| POST | `/attachments/:id/apply` | editor | Vorschläge übernehmen (siehe unten), alles in einer Transaktion |
| POST | `/attachments/:id/dismiss` | editor | Dokument ohne Übernahme behalten |
| POST | `/attachments/:id/undo-auto` | editor | Seit 1.5.0: automatisches Übernehmen zurücknehmen. Löscht die dabei angelegten Einträge (außer solchen, die seither geändert wurden oder an denen ein anderes Dokument hängt), Dokument und Dateien bleiben, Vorschläge wieder `done`. Antwort `{removed, kept, attachment}`; 409, wenn nichts zurückzunehmen ist |

`Attachment.analysisStatus`: `null` (nie analysiert) · `pending` · `grouped` (Teil einer gemeinsamen Auswertung) · `done` (Vorschläge warten) · `failed` (`analysisError` nennt den Grund) · `applied` · `dismissed`.

`suggestedTripTitle` (oder `null`) ist ein Vorschlag für den Reisenamen, den die Web-App beim Start einer Reise aus Dokumenten übernimmt.

`files[]` nennt die gelesenen Dateien `{id, filename}`; mehr als eine, wenn sie zusammen ausgewertet wurden.

`items[]` der Analyse: `{index, data, confidence: high|medium|low, match: {itemId, title, reason, changes[]} | null, problems[]}`.

**Automatisch übernehmen (seit 1.5.0):** Einstellung `autoApply` in `/me/settings` (Standard `false`). Ist sie an, übernimmt der Server Analysen, die
im Hintergrund laufen (`?background=1`, „zusammen auswerten“ mit `?background=1`, Buchungsmail und `POST /mail/inbox`, die genau einer Reise
zugeordnet werden), ohne Prüfbildschirm, wenn sie **sicher** sind: keine Kreuzfahrt, keine Warnungen, jeder Eintrag `confidence: high` ohne
`problems`, nur neue Einträge (ein gleicher vorhandener Eintrag ohne Unterschied wird übersprungen, jede Änderung an Vorhandenem braucht die Prüfung),
mindestens ein neuer Eintrag. Mitteilung „✅ Automatisch übernommen: n Einträge“ mit `documentId`; zurück mit `POST /attachments/:id/undo-auto`.
Beim Übernehmen (von Hand oder automatisch) gehört das Dokument zu **allen** angelegten und aktualisierten Einträgen.
`match` verweist auf einen vorhandenen Eintrag derselben Buchung. `cruise`: `{data, match, newDays, updatedDays, problems[]}`.

`POST /attachments/:id/apply`:
```json
{
  "items": [
    { "action": "create", "data": { "type": "hotel", "title": "…", "startLocal": "2027-05-08T14:00", "…": "…" } },
    { "action": "update", "itemId": "<id aus match>", "data": { "startLocal": "2027-05-08T15:00" } },
    { "action": "skip", "data": {} }
  ],
  "cruise": { "action": "create | update | skip", "cruiseId": "<bei update>", "data": { "shipName": "…", "days": [ … ] } }
}
```
`create` validiert wie `POST /trips/:id/items`. `update` führt `data` in den vorhandenen Eintrag ein (vorhandener Titel und
Notizen bleiben, neue Angaben ersetzen leere oder abweichende Felder, `details` werden zusammengeführt). Die Kreuzfahrt wird
zuerst verarbeitet. Schlägt ein Teil fehl, wird nichts gespeichert. Das Dokument wird am ersten angelegten oder aktualisierten
Eintrag abgelegt. Nach jedem Übernehmen werden Landausflüge ohne Hafentag dem einzigen Hafentag ihres Datums zugeordnet, damit die
Reihenfolge der Dokumente keine Rolle spielt.

## Timeline

`GET /trips/:id/timeline`
```json
{
  "tripId": "…", "updatedAt": "…", "defaultTimezone": "Europe/Zurich",
  "phases": [
    { "kind": "pre", "title": "Anreise", "cruiseId": null, "startDate": "2027-05-08", "endDate": "2027-05-10",
      "days": [ { "date": "2027-05-08", "cruiseDay": null,
                  "entries": [ { "itemId": "…", "role": "start", "time": "09:40", "timezone": "Europe/Zurich", "item": { … } } ] } ] },
    { "kind": "cruise", "title": "Kreuzfahrt · MS Aurora", "cruiseId": "…", "days": [ { "date": "…", "cruiseDay": { … }, "entries": [] } ] },
    { "kind": "post", "title": "Abreise", … }
  ],
  "warnings": [
    { "level": "warning", "code": "excursion_tight", "message": "Nur 15 min …", "itemId": "…", "cruiseDayId": "…", "role": "start" }
  ]
}
```

- `pace`: persönlicher Zeitbedarf des Aufrufers oder `null`. Die Texte in `warnings` nennen dann beide Zeiten („30 min normal, 45 min persönlich“); `personal: true` heißt, dass es normal reicht und nur mit dem persönlichen Zeitbedarf zu knapp ist.
- `kind`: `trip` (keine Kreuzfahrt), `pre` (Anreise), `cruise`, `between`, `post` (Abreise). Bei vorhandener Kreuzfahrt sind `pre` und `post` immer enthalten, auch ohne Einträge.
- `role: "end"` = zweiter Auftritt eines mehrtägigen Eintrags (Hotel-Check-out, Mietwagen-Rückgabe, Parkplatz-Ausfahrt)
- Kreuzfahrt-Phasen enthalten jeden Tag der Route, auch Seetage ohne Einträge.

Warnungscodes:

| Code | Level | Bedeutung |
|---|---|---|
| `embark_missed` | error | Anreise kommt nach *Alle an Bord* an |
| `embark_tight` | warning | < 4 h (Flug) bzw. < 2 h (sonst) bis *Alle an Bord* |
| `embark_same_day` | info | Anreise per Flug am Einschiffungstag |
| `disembark_conflict` | error | Abreise startet vor Ankunft des Schiffs |
| `disembark_tight` | warning | < 3 h (Flug) bzw. < 1 h nach Ausschiffung |
| `hotel_checkout_late` | error | Hotel-Check-out am Einschiffungstag liegt nach *Alle an Bord* (Warnung gehört zum Check-out, `role: "end"`) |
| `hotel_embark_tight` | warning | < 2 h zwischen Check-out und *Alle an Bord* (`role: "end"`) |
| `hotel_wait_boarding` | info | > 3 h zwischen Check-out und Öffnung des Check-ins am Schiff (`role: "end"`) |
| `hotel_checkin_wait` | info | > 3 h zwischen Ausschiffung und Hotel-Check-in |
| `hotel_overlaps_cruise` | warning | Hotelbuchung überschneidet sich mit der Kreuzfahrt um mehr als 12 h (also mindestens eine Nacht) |
| `hotel_late_arrival` | info | Ankunft am Hotel nach 22:00 |
| `hotel_early_arrival` | info | Ankunft > 4 h vor dem Check-in |
| `parking_short` | warning | Parkplatz endet vor dem Ende der Rückreise |
| `stop_no_lodging` | warning | Für Nächte einer Station (Typ `stop`) ist keine Unterkunft eingetragen (Hotel oder Kreuzfahrt) |
| `stop_no_transport` | info | Zwischen zwei aufeinanderfolgenden Stationen ist keine Verbindung eingetragen (Flug, Zug, Bus, Fähre, Transfer, Mietwagen) |
| `stop_overlap` | warning | Zwei Stationen überschneiden sich um mehr als 12 h |
| `excursion_late` | error | Ausflug endet nach *Alle an Bord* |
| `excursion_tight` | warning | Puffer < 30 min (privat: 60, Tender: +30) |
| `excursion_before_arrival` | warning | Beginn vor Ankunft des Schiffs |
| `excursion_no_end` | info | keine Endzeit angegeben |
| `excursion_unlinked` | info | Ausflug während der Kreuzfahrt ohne zugeordneten Hafentag |
| `excursion_sea_day` | warning | Ausflug einem Seetag zugeordnet |

### KI-Prüfung der ganzen Reise

Nur lesend: die KI sieht alle Einträge und Kreuzfahrt-Tage zusammen und meldet Lücken und Widersprüche. Gesendet werden Titel, Zeiten, Orte, Anbieter und kurze Notizen, keine Buchungsnummern, Preise, Telefonnummern oder Dokumente. Läuft im Hintergrund.

| Methode | Pfad | Rolle | Zweck |
|---|---|---|---|
| GET | `/trips/:id/review` | viewer | `{review: null \| {status: pending/done/failed, summary, findings[], error, finishedAt}, stale}`. `stale` ist wahr, wenn die Reise seit der Prüfung geändert wurde |
| POST | `/trips/:id/review` | editor | Startet die Prüfung (202). Zum Abfragen `GET` wiederholen. 400 bei leerer Reise, 409 ohne API-Schlüssel oder wenn sie schon läuft |

`findings[]`: `{severity: error/warning/hint, title, text, itemIds[], dayIds[], suggestion}`. `/ai/status` meldet zusätzlich `review: true/false`.

**Automatisch (seit 1.6.0):** 7 Tage und 1 Tag vor dem ersten Reisetag um 08:00 (`DEFAULT_TZ`) startet der Server die Prüfung selbst, wenn eine KI
mit Prüffunktion eingerichtet ist (einmal je Stufe, nicht wenn alle Mitglieder die Reise archiviert haben). Das Ergebnis trägt `auto: true`.
Besitzer und Bearbeiter mit `notifications.enabled` und `notifications.autoReview` bekommen eine Mitteilung nur bei **neuen** Fehlern und
Warnungen gegenüber der letzten fertigen Prüfung (gleich = gleiche Stufe und gleicher Titel, ohne Groß/Klein und Satzzeichen).

### Einreise-Checkliste (seit 1.6.0)

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/entry?nationality=` | viewer | `{nationality, check, stale, available}`. Ohne Parameter die Staatsangehörigkeit aus `/me/settings`. `check` = `null` oder `{status: pending\|done\|failed, nationality, startedAt, finishedAt?, error?, summary?, points, model?}`; `stale`: Orte der Reise haben sich seither geändert; `available`: eine KI mit Websuche ist eingerichtet |
| POST | `/trips/:id/entry` | viewer | Startet die Prüfung im Hintergrund (202, Body optional `{nationality}`), danach `GET` abfragen. 400 ohne Staatsangehörigkeit oder ohne Orte, 409 ohne passende KI oder wenn sie schon läuft |

`points`: `[{country, topic: passport|visa|health|customs|transit|other, title, text, source: {title, url}}]`. Nur Punkte mit einer Quelle, die in
der Websuche wirklich vorkam (offizielle Seiten). An die KI gehen nur Staatsangehörigkeit, Zeitraum, Orte (Häfen, Stationen, Hotels, Von/Nach von
Flügen und Zügen) und die Reiseart. „Bereit für die Reise?“ (`/readiness`) zeigt den Punkt `entry` (Checkliste, `level: info`) oder `entry_missing`
(noch nicht geprüft oder veraltet), beide mit `target: "entry"`. `/ai/status` meldet `entryCheck`. Ollama kann nicht suchen, die Kette springt weiter.

### Suche im Dokumentinhalt (seit 1.6.0)

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/doc-search?q=` | viewer | `{documents, indexed, meaning, results: [{attachmentId, filename, snippet, score, how: words\|meaning\|both}]}`, beste Stelle je Dokument, höchstens 20 |

Der Server zerlegt jedes Dokument einmal in Textstücke (PDF-Text, Mail, Textdateien und was die Analyse gelesen hat, also auch Fotos über ihren
Inhalt). Mit Ollama im Heimnetz bekommt jedes Stück eine Einbettung (`OLLAMA_EMBED_MODEL`, Standard `bge-m3`); dann findet die Suche auch nach Sinn
(`meaning: true`). Ohne Ollama oder wenn es nicht antwortet: Suche nach Wörtern (alle Wörter der Anfrage müssen vorkommen). Indexiert wird alle
2 Minuten, einige Dokumente je Runde; `indexed` < `documents` heißt: der Rest folgt.

### Stationen

Eine Station ist ein Eintrag vom Typ `stop`: `title` ist der Ort, `startLocal` die Ankunft, `endLocal` die Abreise, `startTz` die Zeitzone, `details.country` das Land. Sie erscheint in der Zeitleiste mit Ankunft und Abreise und wird wie Hotels als mehrtägiger Eintrag behandelt.

### Hinweise quittieren

Hinweise des Puffer-Checks lassen sich quittieren („gesehen, ist in Ordnung“). Das gilt für alle Mitglieder der Reise und ändert nichts am Plan (kein neuer `updatedAt`).

| Methode | Pfad | Rolle | Zweck |
|---|---|---|---|
| GET | `/trips/:id/timeline` | viewer | Jede Warnung hat zusätzlich `key` (Hash aus Code, Eintrag und Text) und `ack: null` oder `{by, at}` |
| PUT | `/trips/:id/warnings/:key/ack` | editor | Quittiert den Hinweis. 404, wenn er nicht mehr aktuell ist |
| DELETE | `/trips/:id/warnings/:key/ack` | editor | Nimmt die Quittierung zurück |

Ändert sich die Lage (andere Zeiten, anderer Eintrag), ändert sich der Text und damit der `key`: der Hinweis kommt unquittiert zurück.

### Terminal, Gate, Schalter, Kofferband, Gleis

Diese Angaben stehen in `details` des Eintrags: Flug `terminal`, `checkinDesk` (Check-in-Schalter), `gate`, `baggageBelt` (Kofferband bei Ankunft); Zug `platform` (Gleis); Mietwagen `desk` (Schalter). Sie sind oft erst kurz vorher bekannt und werden im Ablauf hervorgehoben, im Abflug-Erinnerung genannt (ohne Kofferband) und von der KI nur gelesen, wenn sie im Dokument stehen.

Ändert ein Bearbeiter eine dieser Angaben über `PATCH /items/:id` und liegt der Termin höchstens 36 Stunden voraus (oder weniger als 8 Stunden zurück), bekommen die **anderen** Mitglieder der Reise eine Push-Nachricht („Gate B12 (vorher B14)“). Pro Person abschaltbar mit `notifications.infoChange` in `/me/settings` (Standard an).

**Reisetag-Abfrage** (KI mit Websuche, optional; `GET /ai/status` meldet `placeLookup: true`):

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| POST | `/items/:id/place-lookup` | editor | Startet die Suche für diesen Flug, Zug oder Mietwagen. 202 mit `{lookup}` (Status `pending`). 400 bei anderen Eintragsarten, 409 ohne KI oder wenn schon eine Suche läuft |
| GET | `/items/:id/place-lookup` | viewer | `{lookup: null \| {status: pending\|done\|failed, startedAt, finishedAt?, error?, summary?, searches?, queries?, findings[]}}` |

`findings[]`: `{key, label, value, current, source: {title, url}, note}`. `key` ist eines der Felder oben, `current` der aktuell eingetragene Wert.
Die Suche sieht nur Flug- bzw. Zugnummer, Airline, Von/Nach, Datum und die bisherigen Ortsangaben, keine Buchungsnummer und keinen Sitzplatz. Sie
nimmt nur Werte von Seiten für genau diesen Termin, jeder Fund hat eine Quelle aus der Suche. Gespeichert wird nichts: Der Client übernimmt
die gewählten Werte mit `PATCH /items/:id` (`details`), das löst wie oben den Push an die anderen aus. Das Ergebnis liegt nur im Speicher des Servers.

**Live-Flugstatus** (seit 0.15.0, optional, AeroDataBox über RapidAPI; Schlüssel als Admin in den Einstellungen oder `FLIGHTDATA_API_KEY`):
Für jeden Flug mit `details.flightNumber` und Uhrzeit fragt der Server von 6 h vor Abflug bis 45 min nach der Ankunft ab (bis 3 h vorher
stündlich, dann alle 30 min, um den Abflug alle 10 min, danach alle 30 min für das Kofferband; etwa 20 Abfragen à 2 API-Einheiten je Flug;
höchstens `monthlyLimit` API-Einheiten im Monat, Standard 380). Quelle in der Anzeige nennen („AeroDataBox“, Bedingung des Anbieters).
Gesendet werden nur Flugnummer, Datum und Abflughafen. Neue Werte für `terminal`, `checkinDesk`, `gate`, `baggageBelt` schreibt er in `details`
(wie eine Änderung von Hand, Push an alle Mitglieder mit `infoChange`, Text „Laut Live-Flugstatus.“). Verspätungen ab 15 min, jede weitere
Änderung um 15 min, „wieder planmäßig“, Annullierung und Umleitung gehen an alle Mitglieder mit `notifications.flightStatus` (Standard an).
Die geplanten Zeiten im Eintrag bleiben unverändert.

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/flight-status` | viewer | `{enabled, flights: {<itemId>: {status, cancelled, diverted, depScheduled, depRevised, arrScheduled, arrRevised, delayMinutes, terminal, checkinDesk, gate, baggageBelt, arrTerminal, arrGate, depAirport, arrAirport, checkedAt, error}}}`. Zeiten als Ortszeit `YYYY-MM-DDTHH:MM`. Nur Flüge, die schon abgefragt wurden; nur `error` gesetzt = Abfrage fehlgeschlagen |
| GET | `/flight-status/config` | Admin | `{configurable, configured, source: settings\|env\|null, keyHint, host, defaultHost, monthlyLimit, usedThisMonth} (beides in API-Einheiten)` |
| PUT | `/flight-status/config` | Admin | `{key?: string\|null, host?, monthlyLimit?}`. Ein neuer Schlüssel wird vorher getestet (400 mit Grund). Nie ausgeliefert |
| GET | `/trips/:id/train-status` | viewer | Seit 1.7.0. `{enabled, db, trains: {<itemId>: {provider: db\|sbb, station, depScheduled, depRevised, delayMinutes, cancelled, platform, platformPlanned, messages[], checkedAt, error}}}`. Züge mit `details.trainNumber` und `details.from`, ab 3 h vor Abfahrt; Schweiz (SBB, ohne Schlüssel), Deutschland mit DB-Zugang. Ein neues Gleis schreibt der Server in `details.platform` (Mitteilung wie bei einer Änderung von Hand). Seit 1.9.0 zusätzlich `connections: {<itemId des ersten Zugs>: {nextItemId, station, arrScheduled, arrRevised, arrDelay, estimated, arrCancelled, depScheduled, depRevised, nextCancelled, plannedMinutes, minutes, checkedAt, error, level: ok\|tight\|missed, needMinutes, needNormalMinutes}}`: Umstieg, wenn der nächste Zug innerhalb von 3 h am Ankunftsbahnhof abfährt; `level` und `needMinutes` gelten für den Abfragenden (5 min mit persönlichem Zeitbedarf). Seit 1.11.0 bei verpasstem Anschluss oder Ausfall `alternatives: [{train, time, platform}]` (höchstens 2 direkte Züge) |
| GET | `/trips/:id/live-buffers` | viewer | Seit 1.11.0. `{buffers: {<itemId des Zugs/Flugs>: {kind: flight\|train\|bus\|ferry\|ship, targetId, name, label, arrRevised, arrDelay, estimated, target, plannedMinutes, minutes, rideMinutes, checkedAt, level: ok\|tight\|missed, needMinutes, needNormalMinutes}}}`: Live-Ankunft gegen den nächsten festen Termin (Eintrag innerhalb 8 h, „Alle an Bord“ innerhalb 12 h). `level`/`needMinutes` für den Abfragenden, Transferdauer dazwischen eingerechnet |
| PUT | `/trips/:id/claims/:itemId` | editor | Seit 1.11.0. `{status: open\|done\|dismissed}` → `{claims}`. 404, wenn es zu dem Eintrag keine Entschädigung gibt |
| GET | `/train-status/config` | Admin | `{dbConfigured, dbClientHint, sbb: true}` |
| PUT | `/train-status/config` | Admin | `{dbClientId, dbApiKey}` zusammen (vorher bei der DB geprüft, 400 mit Grund) oder beide `null` zum Entfernen. Nie ausgeliefert |

**Entschädigung** (seit 1.11.0): `GET /trips/:id/costs` enthält `claims: [{itemId, status: open|done, date, title, name, kind: train|flight, reason:
late|cancelled|missed, delayMinutes, estimated, percent, text, deadline}]`. Der Server legt sie nach der Fahrt an: Zug ab 60 min am Ziel des letzten
Zugs einer Verbindung (25 %, ab 120 min 50 %), Ausfall oder verpasster Anschluss ohne Prozentangabe; Flug ab 3 h oder annulliert (nur mit
europäischer Zeitzone bei Start oder Ziel). Eine Mitteilung an Besitzer und Bearbeiter. Nur ein Hinweis, keine Rechtsprüfung.

**Online-Check-in-Erinnerung** (seit 0.15.0): Für jeden Flug mit Uhrzeit eine Mitteilung „🛂 Online-Check-in LX 1726“ 24 h vor Abflug, oder
`details.checkinHours` Stunden vorher (1 bis 96; die KI liest den Wert aus der Buchung, wenn er dort steht). Pro Person mit
`notifications.checkin` (Standard an). Ohne Buchungsnummer im Text.

### Sperrbildschirm (Live-Aktivität der iPhone-App, seit 0.16.0)

Am Reisetag zeigt die iPhone-App eine Live-Aktivität (Sperrbildschirm, Dynamic Island): den Schritt, der läuft (Flug in der Luft) oder als
nächster in den nächsten 12 h kommt, mit Countdown, Ort, Live-Flugstatus und dem Schritt danach. **Der Server berechnet den Inhalt**, startet
die Aktivität 3 h vor dem ersten Schritt per Push-to-start, aktualisiert sie bei Änderungen (nächster Schritt, neues Gate, Verspätung) und
beendet sie, wenn in den nächsten 12 h nichts mehr kommt. Pro Person abschaltbar mit `notifications.lockScreen` (Standard an).

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| POST | `/live-activity/tokens` | – | `{token, kind: "start"\|"update", tripId?, replaces?}`. `start` = Push-to-start-Token des Geräts (`Activity<…>.pushToStartTokenUpdates`), `update` = Token einer laufenden Aktivität (`activity.pushTokenUpdates`, mit `tripId`). Hex-Text. `replaces` löscht das vorige Token. 409 ohne APNs |
| DELETE | `/live-activity/tokens` | – | `{token}` (beim Abmelden alle eigenen Tokens) |
| GET | `/trips/:id/live-activity` | viewer | `{state: LockState \| null}`: der Inhalt, den der Server gerade senden würde (zum lokalen Start) |

**Attribute** (fest, Typname für Push-to-start **`ReisebuchActivityAttributes`**): `{tripId: String, tripTitle: String}`.

**`LockState`** (`ContentState`, alle Schlüssel immer vorhanden, `null` = unbekannt):

| Feld | Typ | Bedeutung |
|---|---|---|
| `icon` | String | ✈️ 🚆 🚌 ⛴️ 🚕 🚗 🅿️ 🏨 🧭 🎟️ 🍽️ 🚢 ⚓ 🧳 |
| `title` | String | „Zürich → Rom“, „Einschiffung MS Aurora“, „Neapel“ |
| `time` | String | geplante Ortszeit „09:40“ |
| `targetLabel` | String | wohin der Countdown zählt: „Abflug“, „Abfahrt“, „Ankunft“, „Beginn“, „Check-in“, „Check-out“, „Alle an Bord“, „Von Bord bis“ … |
| `target` | Int | Countdown-Ziel, Unix-Sekunden (bei Verspätung die neue Abflugzeit; unterwegs die Ankunft) |
| `place` | String? | „Terminal 2 · Gate B12“ |
| `live` | String? | „+45 min, neu 10:25“, „annulliert“ |
| `alert` | Bool | rot hervorheben (ab 15 min Verspätung, Annullierung) |
| `next` | String? | „🏨 Hotel Artemide · 14:00“ (nur innerhalb von 12 h) |

APNs: `apns-push-type: liveactivity`, Topic `de.theoldphilip.Reisebuch.push-type.liveactivity`, `aps.event` `start`/`update`/`end`, `aps.timestamp`,
`aps.content-state`, `aps.stale-date` (Ziel + 2 h), bei `end` `dismissal-date` (+15 min). Priorität 10 nur bei neuem Schritt, neuem Ort,
Verspätung/Annullierung oder Zeitänderung über 5 min, sonst 5.

### Packliste (seit 0.17.0)

Gemeinsame Liste je Reise. **Abhaken dürfen alle Mitglieder** (auch Betrachter), Anlegen, Ändern und Löschen nur Bearbeiter. Jede Änderung
setzt `trip.updatedAt` (Sync wie bei Einträgen).

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/packing` | viewer | `{items: PackingItem[], categories[], templates: [{id, label, count}], suggest}`; `suggest` = KI-Vorschlag möglich |
| POST | `/trips/:id/packing` | editor | `{text, category?, assignee?}` → `{items}`; 409 wenn derselbe Text (für dieselbe Person) schon da ist |
| POST | `/trips/:id/packing/bulk` | editor | `{items: [{text, category, assignee?}]}` → `{added, items}`; Doppelte werden übersprungen |
| POST | `/trips/:id/packing/template` | editor | `{template}` (`basis`, `cruise`, `city`, `roundtrip`, `flight`, `beach`, `cold`) → `{added, items}` |
| POST | `/trips/:id/packing/suggest` | editor | KI-Vorschläge aus Reiseart, Orten, Zeitraum und Wetter: `{suggestions: [{text, category}], model}`. Nichts wird gespeichert; Übernehmen über `/bulk`. 409 ohne KI |
| POST | `/trips/:id/packing/reset` | editor | alle Haken entfernen → `{items}` |
| PATCH | `/packing/:id` | viewer/editor | `{checked}` (alle Mitglieder) oder `{text?, category?, assignee?}` (Bearbeiter) → `PackingItem` |
| DELETE | `/packing/:id` | editor | 204 |

`PackingItem`: `{id, text, category, assignee (userId oder null = für alle), checked, checkedBy, checkedAt, sort}`. Kategorien:
`Dokumente`, `Kleidung`, `Hygiene`, `Gesundheit`, `Technik`, `Handgepäck`, `Sonstiges`. An die KI gehen nur Reiseart, Zeitraum, Ortsnamen,
Wetter und die vorhandenen Einträge.

### Wetter (seit 0.17.0)

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/weather` | viewer | `{days: [{date, place, icon, text, tMax, tMin, rain, wind}], source: "Open-Meteo"}` für Reisetage von heute bis 15 Tage voraus |

Ort je Tag: Hafen eines Kreuzfahrt-Tags (nicht Seetag), Station einer Rundreise, Stadt aus der Hotel-Adresse, Ziel eines Flugs/Zugs; Tage ohne
neuen Ort behalten den letzten. Nur Ortsnamen gehen an Open-Meteo (kein Schlüssel). `rain` = höchste Regenwahrscheinlichkeit in %, `wind` = km/h.
Zwischenspeicher 3 h.

### KI-Verbrauch (seit 0.17.0, Admin)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/ai/usage` | `{current, previous, prices, monthlyBudget, missingPrices[]}`; Monat = `{month, rows: [{provider, label, model, calls, input, output, searches, cost}], total, complete}`. `cost` in US-Dollar geschätzt, `null` ohne Preis |
| PUT | `/ai/usage/settings` | `{prices?: {anthropic?\|openai?\|gemini?: {input, output, search?} \| null}, monthlyBudget?: number \| null}`. Preise in $ je Mio. Tokens bzw. je 1000 Websuchen. Claude hat eingebaute Listenpreise |

Bei 80 % und 100 % des Monatsbudgets bekommen Admins je einmal eine Mitteilung („💸 KI-Budget …“, `url` `/settings/ki`).

### Rund um die Reise (seit 0.19.0)

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/trips/:id/readiness` | viewer | „Bereit für die Reise?“: `{start, daysLeft, points: [{code, level: error\|warning\|info, title, text, count, target}]}`. `target` sagt, wohin der Client springt: `timeline`, `costs`, `interview`, `docs`, `packing`, `review`, `cruise`. Mitteilung 7 Tage und 1 Tag vor Beginn um 09:00, nur bei `error`/`warning` und `notifications.readiness` |
| GET | `/trips/:id/costs/interview` | viewer | Kosten-Interview: `{questions: [{target: item\|cruise, id, type, title, date, missing: [cost, currency, paymentStatus, dueDate], current, provider, confirmation}]}` nach Datum. Antworten mit `PATCH /items/:id` bzw. `/cruises/:id`. „In anderem Preis enthalten“ = `details.costIncluded: true`, „Keine Kosten / nicht stattgefunden“ = `details.costNone: true` (beide zählen nicht als „ohne Preis“ und werden nicht mehr gefragt; bei der Kreuzfahrt: `cost: 0`, `paymentStatus: paid`) |
| GET | `/search?q=` | – | Suche in allen eigenen Reisen inkl. Archiv (ab 2 Zeichen): `{hits: [{tripId, tripTitle, archived, kind: trip\|item\|cruise\|day\|document\|packing, id, title, snippet, date}]}`, höchstens 60 |
| POST | `/trips/:id/copy` | viewer | Als Vorlage: `{title, startDate, packing?}` → 201 `{tripId, trip}`. Alle Daten um den Abstand verschoben; Preise, Zahlungen, Buchungsnummern, Ortsfelder (Gate …), Sitz/Zimmer, Kabine, Dokumente und Mitglieder nicht kopiert; Packliste ohne Haken |
| GET | `/stats` | – | Statistik über alle eigenen Reisen: `{trips, kinds, nights, cruiseNights, seaDays, hotelNights, flights, trains, ports, countries[], topPorts[], byYear: [{year, trips, nights, costs: {CUR: total}}]}` |
| GET | `/trips/:id/emergency` | viewer | Notfall-Seite: `{ships: [{shipName, cruiseLine, cabin, bookingRef}], sections: [{title, subtitle, infos[]}], bookings: [{title, provider, confirmation}]}` (Infos der Art `emergency` und `phone`) |
| GET | `/trips/:id/report` | viewer | Rückblick als vollständige HTML-Seite (`text/html`) zum Drucken oder als PDF sichern: Route, Ablauf, Kosten je Währung |

**Wallet:** Eine Bordkarte als `.pkpass` wird wie jedes Dokument hochgeladen (`POST /trips/:id/attachments`); `GET /attachments/:id` liefert sie mit ihrem MIME-Typ (`application/vnd.apple.pkpass`). Die iPhone-App bietet „Zu Wallet hinzufügen“.

### Betrieb und Export (seit 1.0.0)

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/admin/status` | Admin | `{version, builtAt, startedAt, schema, counts, backup: {latest, check, copy: null | {dir, ok, at, file, uploads, message}}, storage: {database, uploads, backups, diskFree, diskTotal}, docIndex: {documents, indexed, withMeaning}, expiries: [{kind: certificate\|appProfile, label, date, daysLeft, action}], ai: {active[], costThisMonth, costComplete, ollama: null | {url, model, reachable, version, installed, loaded[], error}}, flight: {configured, used, limit}, mail: {configured, lastPoll, lastError}, push: {apns, webDevices, appDevices}, problems: [{at, level, message}]}` |
| POST | `/admin/backup/check` | Admin | Neuestes Backup jetzt prüfen (sonst einmal täglich): `{at, file, ok, message, trips, size}` |
| PUT | `/admin/expiries` | Admin | `{appProfile: "JJJJ-MM-TT" \| null}` Ablauf der App-Signatur (Standard 2027-11-01); das Zertifikat liest der Server selbst |
| GET | `/export` | – | Alle eigenen Reisen (mit Archiv) als ZIP: je Reise `reise.json`, `rueckblick.html`, `dokumente/…`; dazu `reisen.json` und `LIESMICH.txt` |

Admins bekommen Mitteilungen 60, 14 und 1 Tag vor dem Ablauf von Zertifikat und App-Signatur (ab 09:00, `url` `/settings/status`) und wenn die
tägliche Prüfung des neuesten Backups (`PRAGMA quick_check`, Zahl der Reisen) fehlschlägt. `problems` sind die letzten 30 Warnungen und Fehler des
Protokolls seit dem Start (nur im Speicher).

### Fristen, Pass und Home Assistant (seit 1.7.0)

- **Fristen** stehen in `details` eines Eintrags: `cancelUntil` (kostenlos stornierbar bis) und `bookBy` (buchen bis), je `YYYY-MM-DD` oder
  `YYYY-MM-DDTHH:MM`. Die KI liest sie nur, wenn das Dokument sie nennt. Zusammen mit offenen Zahlungen (`dueDate`) gibt es eine Mitteilung
  7 Tage und 1 Tag vorher um 09:00 an Besitzer und Bearbeiter (`notifications.deadlines`, Standard an). `/readiness` liefert `deadlines_soon`
  (Fristen in den nächsten 14 Tagen, Ziel `timeline`).
- **Pass:** `PATCH /me/settings` mit `passportExpiry` (`YYYY-MM-DD` oder null), nur das Ablaufdatum. `/readiness` liefert für die fragende Person
  `passport` (error: läuft vor Reiseende ab; warning: weniger als 6 Monate nach Reiseende; Ziel `entry`). Mitteilung einmal, sobald eine Reise in
  den nächsten 120 Tagen beginnt.
- **Home Assistant** (Admin): Reisebuch sendet alle 5 min per `POST` an einen Webhook `{source: "reisebuch", version, sentAt, away, trip: {title,
  departureAt, returnAt, byCar} | null, minutesToDeparture, ollama: ok|down|null}` (Zeiten ISO in UTC). Gezählt werden die nicht archivierten Reisen
  des Admins, der es eingerichtet hat; laufende Reise vor der nächsten (höchstens 60 Tage voraus). `byCar` = erster Schritt ist ein Parkplatz.

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| GET | `/ha/config` | Admin | `{configured, webhookHint, lastAt, lastOk, lastError}` (Adresse nie ganz) |
| PUT | `/ha/config` | Admin | `{webhookUrl: string\|null}` (`http(s)://…/api/webhook/<id>`, id ≥ 8 Zeichen). Sendet sofort einmal |
| POST | `/ha/test` | Admin | sendet jetzt: `{ok, error, sent: <Nachricht>, config}` |

`GET /admin/status` hat dazu `train: {db}` und `homeAssistant: {lastAt, ok, error} | null`.

### Buchungsmails (seit 1.1.0)

Ein eigenes Postfach (IMAP), an das die Familie Buchungsbestätigungen weiterleitet. Der Server ruft es alle 3 Minuten ab (höchstens 10 Mails je
Runde). Gelesen werden nur Mails, deren Absender ein Mitglied unter `mailAddresses` eingetragen hat; andere werden nur als gelesen markiert.
Aus jeder Mail entsteht `Betreff.txt` (Betreff, Datum, Text; HTML wird zu Text) plus PDF- und Bild-Anhänge. Eine als Anhang
weitergeleitete Mail (`message/rfc822`, `.eml`) wird geöffnet: ihr Absender, Betreff, Text und Anhänge zählen mit (seit 1.2.1). Die KI liest alles zusammen ohne
Reisebezug. Passt genau eine Reise des Absenders (Rolle owner/editor, nicht archiviert; Daten ±2 Tage, bei mehreren entscheidet das Schiff),
landen die Dateien dort als Dokumentgruppe (Mailtext führt, Analyse `done`) und es kommt die Mitteilung „📧 Buchungsmail gelesen: Reise“ mit
`documentId`. Sonst wartet die Mail im Posteingang des Absenders („📥 Buchungsmail im Posteingang“, `url` `/`). Ohne KI immer Posteingang.
Erledigte Mails werden gelesen markiert und in den IMAP-Ordner „Reisebuch“ verschoben.

| Methode | Pfad | Rolle | Beschreibung |
|---|---|---|---|
| PATCH | `/me/settings` | – | zusätzlich `{mailAddresses: string[]}` (höchstens 5, klein geschrieben); 409, wenn eine Adresse schon bei einem anderen Konto steht |
| GET | `/mail/info` | – | `{enabled, address}`: Postfach an? An welche Adresse weiterleiten? |
| GET | `/mail/config` | Admin | `{enabled, fromEnv, address, host, port, secure, user, folder, hasPassword, status: {lastPoll, lastError, lastResult: {read, unknownSender, assigned, inbox}}}` (nie das Passwort) |
| PUT | `/mail/config` | Admin | `{host, port=993, secure=true, user, password?, folder="INBOX", address?}`; leeres Passwort = bisheriges. Die Verbindung wird vor dem Speichern geprüft (400 mit Grund). `null` entfernt die Einstellungen |
| POST | `/mail/poll` | Admin | Jetzt abrufen; Antwort wie `GET /mail/config`. 409 ohne Postfach |
| POST | `/mail/inbox` | – | (seit 1.2.0) Dokumente ohne Reise, z. B. aus dem Teilen-Menü „Automatisch zuordnen“: multipart mit bis zu 10 Teilen `file` (PDF, Bilder, Text, `.eml`) und optional Feld `text` (wird `Geteilter Text.txt`). Gelesen wie eine Buchungsmail (zusammen, ohne Reisebezug, Zuordnung nach Datum, sonst Posteingang). `?background=1` → 202 `{id, status: "pending"}`, danach Mitteilung „📄 Dokument gelesen: Reise“ (mit `documentId`) bzw. „📥 Dokument im Posteingang“; ohne → 201 `{id, outcome: assigned\|inbox, tripId, documentId}`. 400 bei unlesbarem Dateityp, 413 bei mehr als 10 Dateien oder zu großer Datei. Braucht kein Postfach |
| GET | `/mail/inbox` | – | Eigene, noch nicht zugeordnete Mails und geteilte Dokumente: `[{id, source: mail\|share, subject, receivedAt, status: analyzed\|stored\|failed\|pending, error, files[], summary, proposals, suggestedTripTitle, cruise, candidates: [{id, title}]}]` |
| POST | `/mail/inbox/:id/assign` | Editor der Reise | `{tripId}` → `{tripId, documentId}`; danach Prüfdialog des Dokuments wie bei jedem Upload |
| POST | `/mail/inbox/:id/new-trip` | – | `{title?}` → 201 `{tripId, documentId}`; Titel sonst Vorschlag der KI oder Betreff, Art `cruise` bei Kreuzfahrt, sonst `roundtrip` |
| DELETE | `/mail/inbox/:id` | – | Mail und ihre Dateien löschen (204); 409 solange sie gelesen wird |

Einträge, die bei einem Neustart noch gelesen wurden, stehen danach als `failed` („unterbrochen“) im Posteingang.

Alternativ zur Einstellung: `MAIL_IMAP_HOST`, `MAIL_IMAP_PORT`, `MAIL_IMAP_SECURE`, `MAIL_IMAP_USER`, `MAIL_IMAP_PASSWORD`, `MAIL_IMAP_FOLDER`,
`MAIL_ADDRESS` in der `.env` (Einstellungen gehen vor).

### Kosten

Preis und Zahlung gibt es an Einträgen und an der Kreuzfahrt (Gesamtpreis der Buchung), mit denselben Feldern:

| Feld | Bedeutung |
|---|---|
| `cost` | Betrag oder `null` |
| `currency` | 3-stelliger Code (`EUR`, `CHF` …) oder `null`. Es wird nie eine Währung angenommen |
| `paymentStatus` | `open`, `deposit` (angezahlt), `paid` oder `null` (keine Angabe, zählt als offen) |
| `paidAmount` | bereits angezahlt; nur bei `deposit`, sonst speichert der Server `null` |
| `dueDate` | `JJJJ-MM-TT`, bis wann der (Rest-)Betrag zu zahlen ist, oder `null` |

Die KI liest Preise aus Buchungsbestätigungen (`cost`, `currency` an Einträgen und an `cruise` im Vorschlag) und bei Einträgen auch den
Zahlungsstand (`paymentStatus`, `paidAmount`, `dueDate`), nur wenn das Dokument ihn ausdrücklich nennt. Den Zahlungsstand der Kreuzfahrt trägt
der Nutzer ein: Die Antwortstruktur der KI muss klein bleiben, die API lehnt sie sonst ab („compiled grammar is too large“). Beim Aktualisieren füllt ein Dokument nur Lücken:
einen eingetragenen Preis und einen eingetragenen Zahlungsstand ändert es nie.

`GET /trips/:id/costs` liefert die Übersicht, auf dem Server gerechnet:
```json
{
  "currencies": [{ "currency": "EUR", "total": 3900, "paid": 920, "open": 2980, "unstated": 0,
                   "groups": [{ "kind": "cruise", "count": 1, "total": 3480, "paid": 500, "open": 2980, "entryIds": ["…"] }] }],
  "withoutCurrency": [CostEntry],
  "missingPrice": [{ "kind": "flight", "count": 2, "entryIds": ["…"] }],
  "due": [CostEntry],
  "entries": [CostEntry]
}
```
`CostEntry`: `{id, source: item|cruise, kind, title, date, cost, currency, paymentStatus, paid, open, dueDate}`. `kind` ist der Eintragstyp oder
`cruise`. Währungen werden nie zusammengezählt oder umgerechnet; die größte Summe steht zuerst. Beträge ohne Währung stehen nur in
`withoutCurrency`. `missingPrice` nennt gebuchte Leistungen ohne Preis (Kreuzfahrt, Flug, Zug, Bus, Fähre, Transfer, Mietwagen, Parkplatz,
Übernachtung, Landausflug), nicht Aktivitäten, Restaurants, Ausgaben, Stationen und Notizen. `due` enthält offene Beträge mit Fälligkeit, früheste zuerst.

**Umrechnung (seit 1.6.0):** Hat der Aufrufer in `/me/settings` eine eigene Währung `homeCurrency` (3 Buchstaben, Standard `null`) und kommen in der
Reise andere Währungen vor, enthält die Antwort `converted: {currency, total, paid, open, rateDate, missing}`: ungefähre Summe aller Währungen mit den
Referenzkursen der EZB (täglich, im Server zwischengespeichert, höchstens alle 12 h neu geladen). `missing` nennt Währungen ohne EZB-Kurs (nicht
enthalten). Sonst `converted: null`; sind die Kurse nie erreichbar gewesen, zusätzlich `convertError`. Gespeicherte Beträge ändern sich nie.

**Ausgabe per Foto (seit 1.6.0):** Eintragstyp `expense` („Ausgabe“). `POST /trips/:id/documents?receipt=1` (sonst wie unten) markiert das Dokument
als Beleg (`purpose: "receipt"` am Dokument); die KI schlägt genau einen Eintrag vor (`expense` oder `restaurant`, Betrag, Währung, Datum, Geschäft,
`paymentStatus: paid`). Gespeichert wird erst mit „Übernehmen“ wie bei jedem Dokument.

