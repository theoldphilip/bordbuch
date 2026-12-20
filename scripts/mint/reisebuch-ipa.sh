#!/usr/bin/env bash
# App-Installer (früher „Reisebuch-IPA“): holt die neueste signierte IPA einer App aus ihrem Repository,
# prüft die SHA-256-Prüfsumme und installiert sie per USB auf iPhone oder iPad (Linux Mint, libimobiledevice).
# Apps: Reisebuch (theoldphilip/bordbuch) und Gym-App (theoldphilip/gym-native). Weitere Apps: Tabelle APPS ergänzen.
#
# Benötigt: gh (angemeldet mit `gh auth login`), curl, python3, sha256sum, zenity,
#           ideviceinstaller, libimobiledevice-utils (idevice_id, idevicepair, ideviceinfo).
#   sudo apt install gh curl zenity ideviceinstaller libimobiledevice-utils usbmuxd
#
# Aufruf:
#   app-installer.sh                Fenster: App wählen, laden, prüfen, auf Knopfdruck installieren
#   reisebuch-ipa.sh                wie bisher: gleich das Reisebuch (ohne Auswahl)
#   … --app reisebuch|gym           App fest wählen (ohne Auswahl)
#   … --terminal                    dasselbe ohne Fenster, Rückfragen im Terminal
#   … --nur-laden                   nur laden und prüfen, nichts installieren (ohne --app: Reisebuch)
#   … --einrichten                  Eintrag „App-Installer“ im Startmenü anlegen (ersetzt „Reisebuch-IPA“)
#   … --udid                        Gerätekennung (UDID) des angeschlossenen Geräts anzeigen (zum Registrieren)
#
# Das GitHub-Token kommt aus `gh auth token` (oder der Umgebungsvariablen GH_TOKEN) und wird nirgends gespeichert.
# Ablage der Downloads: ~/Downloads/<App>/<Version>-b<Build>/

# shellcheck disable=SC1111  # deutsche Anführungszeichen sind gewollt
set -euo pipefail

# ---------- Apps ----------
# Schlüssel|Anzeigename|Repository|IPA-Ordner|IPA-Name vor <Version>-b<Build>.ipa|Bundle-ID|Download-Ordner|Hinweis nach der Installation
APPS=(
  "reisebuch|Reisebuch|theoldphilip/bordbuch|ios/Installation|Reisebuch-|de.theoldphilip.Reisebuch|Reisebuch|"
  "gym|Gym-App|theoldphilip/gym-native|Installation|GymNative-|de.theoldphilip.GymNative|Gym-App|Die Watch-App kommt über das gekoppelte iPhone auf die Watch (falls nicht von selbst: auf dem iPhone in der Watch-App installieren)."
)
BRANCH="main"
TITLE="App-Installer"

APP=""
MODE="gui"
ONLY_DOWNLOAD=0
SHOW_UDID=0
want_app=0
for arg in "$@"; do
  if [[ "$want_app" -eq 1 ]]; then APP="$arg"; want_app=0; continue; fi
  case "$arg" in
    --app) want_app=1 ;;
    --app=*) APP="${arg#--app=}" ;;
    --terminal) MODE="tty" ;;
    --nur-laden) ONLY_DOWNLOAD=1; MODE="tty" ;;
    --einrichten) MODE="setup" ;;
    --udid) SHOW_UDID=1 ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unbekannte Option: $arg (siehe --help)" >&2; exit 2 ;;
  esac
done
[[ "$want_app" -eq 0 ]] || { echo "--app braucht einen Namen: reisebuch oder gym" >&2; exit 2; }
# Alter Name (reisebuch-ipa.sh, auch als Verweis) und reines Laden: ohne --app wie bisher das Reisebuch.
if [[ -z "$APP" ]] && { [[ "$(basename "$0")" == reisebuch-ipa* ]] || [[ "$ONLY_DOWNLOAD" -eq 1 ]]; }; then
  APP="reisebuch"
fi
if [[ "$MODE" == "gui" ]] && { ! command -v zenity >/dev/null || [[ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; }; then
  MODE="tty"
fi

# ---------- Ausgabe: Fenster oder Terminal ----------
info() {
  if [[ "$MODE" == "gui" ]]; then zenity --info --title="$TITLE" --width=420 --text="$1" 2>/dev/null || true
  else printf '%s\n' "$1"; fi
}
fail() {
  if [[ "$MODE" == "gui" ]]; then zenity --error --title="$TITLE" --width=460 --text="$1" 2>/dev/null || true
  else printf 'FEHLER: %s\n' "$1" >&2; fi
  exit 1
}
# ask "Frage" "Ja-Knopf" → 0 bei Ja
ask() {
  if [[ "$MODE" == "gui" ]]; then
    zenity --question --title="$TITLE" --width=460 --text="$1" --ok-label="$2" --cancel-label="Abbrechen" 2>/dev/null
  else
    local answer
    printf '%s\n%s? [j/N] ' "$1" "$2"
    read -r answer
    [[ "$answer" == [jJyY]* ]]
  fi
}
# busy "Text" Befehl… → führt den Befehl aus, im Fenster mit Fortschrittsbalken; Rückgabe = Exit-Code des Befehls
busy() {
  local text="$1"; shift
  if [[ "$MODE" == "gui" ]]; then
    local rc_file; rc_file="$(mktemp)"
    ( "$@"; echo $? >"$rc_file" ) | zenity --progress --pulsate --auto-close --no-cancel \
      --title="$TITLE" --width=420 --text="$text" 2>/dev/null || true
    local rc; rc="$(cat "$rc_file")"; rm -f "$rc_file"
    return "${rc:-1}"
  else
    printf '%s\n' "$text"
    "$@"
  fi
}

# ---------- Einrichten: Startmenü-Eintrag ----------
if [[ "$MODE" == "setup" ]]; then
  bin="${HOME}/.local/bin"
  apps="${HOME}/.local/share/applications"
  target="${bin}/app-installer.sh"
  mkdir -p "$bin" "$apps"
  if [[ "$(readlink -f "$0")" != "$(readlink -f "$target" 2>/dev/null || true)" ]]; then
    install -m 755 "$0" "$target"
  fi
  # Alter Name bleibt als Verweis: `reisebuch-ipa.sh` installiert weiter gleich das Reisebuch.
  ln -sfn "app-installer.sh" "${bin}/reisebuch-ipa.sh"
  rm -f "${apps}/reisebuch-ipa.desktop"
  cat >"${apps}/app-installer.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=App-Installer
Comment=Neueste Reisebuch- oder Gym-App laden, prüfen und auf iPhone oder iPad installieren
Exec=${target}
Icon=phone
Terminal=false
Categories=Utility;
DESKTOP
  echo "Eingerichtet: ${target} (dazu ${bin}/reisebuch-ipa.sh als Verweis)"
  echo "Startmenü-Eintrag „App-Installer“ angelegt, „Reisebuch-IPA“ entfernt (ggf. einmal ab- und anmelden)."
  exit 0
fi

# ---------- Gerätekennung anzeigen (zum Registrieren im Developer-Portal) ----------
if [[ "$SHOW_UDID" -eq 1 ]]; then
  for tool in idevice_id ideviceinfo idevicepair; do
    command -v "$tool" >/dev/null || { info "${tool} fehlt: sudo apt install libimobiledevice-utils usbmuxd"; exit 1; }
  done
  udid="$(idevice_id -l 2>/dev/null | head -n1 || true)"
  if [[ -z "$udid" ]]; then info "Kein Gerät gefunden. iPhone oder iPad per USB anschließen, entsperren und „Vertrauen“ tippen."; exit 1; fi
  idevicepair -u "$udid" validate >/dev/null 2>&1 || idevicepair -u "$udid" pair >/dev/null 2>&1 || true
  name="$(ideviceinfo -u "$udid" -k DeviceName 2>/dev/null || echo Gerät)"
  type="$(ideviceinfo -u "$udid" -k ProductType 2>/dev/null || echo ?)"
  echo "$udid"
  info "${name} (${type})

UDID: ${udid}

Im Developer-Portal unter Certificates, IDs & Profiles → Devices → + eintragen (Plattform iOS)."
  exit 0
fi

# ---------- App wählen ----------
if [[ -z "$APP" ]]; then
  keys=(); names=()
  for entry in "${APPS[@]}"; do IFS='|' read -r k n _ <<<"$entry"; keys+=("$k"); names+=("$n"); done
  if [[ "$MODE" == "gui" ]]; then
    rows=()
    for i in "${!keys[@]}"; do rows+=("${keys[$i]}" "${names[$i]}"); done
    APP="$(zenity --list --title="$TITLE" --width=380 --height=260 --text="Welche App installieren?" \
      --column=Schlüssel --column=App --hide-column=1 --print-column=1 --ok-label="Weiter" --cancel-label="Abbrechen" \
      "${rows[@]}" 2>/dev/null || true)"
    APP="${APP%%|*}"
    [[ -n "$APP" ]] || exit 0
  else
    printf 'Welche App installieren?\n'
    for i in "${!keys[@]}"; do printf '  %d) %s\n' "$((i + 1))" "${names[$i]}"; done
    printf 'Nummer [1]: '
    read -r choice || exit 0
    choice="${choice:-1}"
    if ! [[ "$choice" =~ ^[0-9]+$ ]] || ((choice < 1 || choice > ${#keys[@]})); then
      echo "Keine gültige Auswahl." >&2; exit 2
    fi
    APP="${keys[$((choice - 1))]}"
  fi
fi
found=0
for entry in "${APPS[@]}"; do
  IFS='|' read -r k APP_NAME REPO IPA_DIR IPA_PREFIX BUNDLE_ID CACHE_NAME DONE_HINT <<<"$entry"
  if [[ "$k" == "$APP" ]]; then found=1; break; fi
done
[[ "$found" -eq 1 ]] || fail "Unbekannte App: ${APP} (bekannt: reisebuch, gym)"
CACHE="${HOME}/Downloads/${CACHE_NAME}"
TITLE="${APP_NAME} – App-Installer"

# ---------- Voraussetzungen ----------
missing=()
for cmd in gh curl python3 sha256sum; do command -v "$cmd" >/dev/null || missing+=("$cmd"); done
if [[ "$ONLY_DOWNLOAD" -eq 0 ]]; then
  for cmd in ideviceinstaller idevice_id idevicepair ideviceinfo; do command -v "$cmd" >/dev/null || missing+=("$cmd"); done
fi
if ((${#missing[@]})); then
  fail "Es fehlen Programme: ${missing[*]}

Installieren mit:
sudo apt install gh curl python3 ideviceinstaller libimobiledevice-utils usbmuxd zenity"
fi

TOKEN="${GH_TOKEN:-$(gh auth token 2>/dev/null || true)}"
[[ -n "$TOKEN" ]] || fail "Nicht bei GitHub angemeldet. Einmal im Terminal ausführen:

gh auth login"

api() {   # api <Pfad im Repo> [raw]
  local accept="application/vnd.github+json"
  [[ "${2:-}" == raw ]] && accept="application/vnd.github.raw"
  curl -fsSL --retry 2 -H "Authorization: Bearer ${TOKEN}" -H "Accept: ${accept}" \
    "https://api.github.com/repos/${REPO}/contents/$1?ref=${BRANCH}"
}

# ---------- Neueste Version finden ----------
listing="$(api "$IPA_DIR")" || fail "GitHub nicht erreichbar oder kein Zugriff auf ${REPO}.
Internet prüfen, notfalls neu anmelden: gh auth login"

latest="$(python3 -c '
import json, re, sys
names = [x["name"] for x in json.load(sys.stdin)
         if x.get("type") == "dir" and re.fullmatch(r"\d+\.\d+\.\d+-b\d+", x["name"])]
names.sort(key=lambda n: tuple(int(p) for p in re.findall(r"\d+", n)))
print(names[-1] if names else "")
' <<<"$listing")"
[[ -n "$latest" ]] || fail "Im Repository liegt unter ${IPA_DIR} noch keine IPA."

version="${latest%-b*}"
build="${latest##*-b}"
dir="${CACHE}/${latest}"
ipa_name="${IPA_PREFIX}${latest}.ipa"
mkdir -p "$dir"

# ---------- Laden und prüfen ----------
download() {
  api "${IPA_DIR}/${latest}/SHA256.txt" raw >"${dir}/SHA256.txt.neu" &&
  api "${IPA_DIR}/${latest}/${ipa_name}" raw >"${dir}/${ipa_name}.neu" &&
  mv "${dir}/SHA256.txt.neu" "${dir}/SHA256.txt" &&
  mv "${dir}/${ipa_name}.neu" "${dir}/${ipa_name}"
}
check() { (cd "$dir" && sha256sum --check --status SHA256.txt); }

if [[ -f "${dir}/${ipa_name}" && -f "${dir}/SHA256.txt" ]] && check; then
  loaded="schon vorhanden"
else
  busy "Lade ${APP_NAME} ${version} (Build ${build}) …" download ||
    { rm -f "${dir}"/*.neu; fail "Download von ${latest} fehlgeschlagen."; }
  loaded="neu geladen"
fi

grep -q " ${ipa_name}\$" "${dir}/SHA256.txt" ||
  fail "SHA256.txt nennt nicht ${ipa_name}. Bitte den Ordner ${IPA_DIR}/${latest} im Repository prüfen."
if ! check; then
  mv "${dir}/${ipa_name}" "${dir}/${ipa_name}.ungueltig"
  fail "Prüfsumme stimmt NICHT. Die Datei wurde nicht installiert und in
${dir}/${ipa_name}.ungueltig umbenannt."
fi
sum="$(cut -c1-12 "${dir}/SHA256.txt")"

if [[ "$ONLY_DOWNLOAD" -eq 1 ]]; then
  info "${APP_NAME} ${version} (Build ${build}) ${loaded}, Prüfsumme stimmt (${sum}…).
Datei: ${dir}/${ipa_name}"
  exit 0
fi

# ---------- iPhone oder iPad finden ----------
while :; do
  udid="$(idevice_id -l 2>/dev/null | head -n1 || true)"
  if [[ -z "$udid" ]]; then
    ask "Kein iPhone oder iPad gefunden.

Gerät per USB-Kabel anschließen und entsperren." "Erneut suchen" || exit 0
    continue
  fi
  if ! idevicepair -u "$udid" validate >/dev/null 2>&1; then
    idevicepair -u "$udid" pair >/dev/null 2>&1 || true
    ask "Das Gerät muss diesem Rechner vertrauen.

Auf dem Gerät „Vertrauen“ tippen und den Code eingeben, dann hier weiter." "Weiter" || exit 0
    continue
  fi
  break
done

device="$(ideviceinfo -u "$udid" -k DeviceName 2>/dev/null || echo Gerät)"
ios="$(ideviceinfo -u "$udid" -k ProductVersion 2>/dev/null || echo ?)"
current="$(ideviceinstaller -u "$udid" -l 2>/dev/null | grep -F "${BUNDLE_ID}," | head -n1 | cut -d, -f2 | tr -d '" ' || true)"
if [[ -n "$current" ]]; then current="${APP_NAME} installiert (${current})"; else current="${APP_NAME} nicht installiert"; fi

# ---------- Knopfdruck ----------
ask "Neueste Version: ${APP_NAME} ${version} (Build ${build}), ${loaded}
Prüfsumme stimmt (${sum}…)

Gerät: ${device} (iOS ${ios})
Auf dem Gerät: ${current}

Jetzt installieren?" "Installieren" || exit 0

log="${dir}/installation.log"
install_ipa() { ideviceinstaller -u "$udid" -i "${dir}/${ipa_name}" >"$log" 2>&1; }

if busy "Installiere ${APP_NAME} ${version} auf ${device} …
Gerät entsperrt lassen." install_ipa && ! grep -qiE '^ERROR|error:' "$log"; then
  info "Fertig: ${APP_NAME} ${version} (Build ${build}) ist auf ${device} installiert.${DONE_HINT:+

${DONE_HINT}}"
else
  fail "Installation fehlgeschlagen. Letzte Meldungen:

$(tail -n 6 "$log")

Häufige Ursachen: Gerät gesperrt, Gerät nicht im Ad-hoc-Profil, Profil abgelaufen."
fi
