#!/bin/zsh
# IPA ohne Handarbeit am Mac (seit iOS 1.4.2, 18.12.2026).
# Über SSH darf codesign den Schlüsselbund nicht benutzen. Darum: Archiv unsigniert bauen, die Teile behelfsmäßig (ad hoc) mit ihren
# Berechtigungsdateien signieren und beim Export von Xcode richtig signieren lassen (Apple Distribution, von Apple verwaltet, kein lokaler
# Schlüssel nötig, Anmeldung per API-Schlüssel). Ändert weder Projekt noch Signing-Einstellungen. Nichts am Mac von Hand nötig.
#
# Aufruf im Repo-Stamm auf dem Mac: zsh ios/scripts/ipa.sh <Version> <Build>
# Ergebnis: ios/Installation/<Version>-b<Build>/Reisebuch-<Version>-b<Build>.ipa und SHA256.txt
set -eu
V=$1
B=$2
ROOT=$PWD
P=$ROOT/ios/Reisebuch
W=$ROOT/.bau-$V
rm -rf $W
mkdir -p $W

cd $P
xcodebuild -project Reisebuch.xcodeproj -scheme Reisebuch -configuration Release -destination "generic/platform=iOS" \
  -archivePath $W/Reisebuch.xcarchive CODE_SIGNING_ALLOWED=NO archive > $W/archive.log 2>&1 || { echo "Archiv fehlgeschlagen, Log: $W/archive.log"; exit 1; }
grep -E "warning:" $W/archive.log | grep -v appintentsmetadataprocessor | sort -u || true

APP=$W/Reisebuch.xcarchive/Products/Applications/Reisebuch.app
# Von innen nach außen: erst die Erweiterungen, dann die App.
codesign -f -s - --entitlements ReisebuchShare/ReisebuchShare.entitlements $APP/PlugIns/ReisebuchShare.appex
codesign -f -s - --entitlements ReisebuchWidgetExtension.entitlements $APP/PlugIns/ReisebuchWidgetExtension.appex
codesign -f -s - --entitlements Reisebuch/Reisebuch.entitlements $APP

# Anmeldung bei Apple über den App-Store-Connect-API-Schlüssel (Team-Schlüssel, Admin), nicht über das Xcode-Konto im Schlüsselbund.
# Schlüssel und IDs liegen in <repo>/.signing/ (nie in Git: .git/info/exclude auf dem Mint, kommt per tools/mac sync auf den Mac).
. $ROOT/.signing/asc.env
xcodebuild -exportArchive -archivePath $W/Reisebuch.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath $W/export \
  -allowProvisioningUpdates -authenticationKeyPath $ROOT/.signing/$ASC_KEY_FILE -authenticationKeyID $ASC_KEY_ID \
  -authenticationKeyIssuerID $ASC_ISSUER_ID > $W/export.log 2>&1 || { echo "Export fehlgeschlagen, Log: $W/export.log"; exit 1; }

# Prüfen: Versionen, Berechtigungen, Profile, Signatur
mkdir -p $W/pruef
cd $W/pruef
unzip -q ../export/Reisebuch.ipa
fehler=0
for t in Payload/Reisebuch.app Payload/Reisebuch.app/PlugIns/ReisebuchShare.appex Payload/Reisebuch.app/PlugIns/ReisebuchWidgetExtension.appex; do
  v=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" $t/Info.plist)
  b=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" $t/Info.plist)
  ent=$(codesign -d --entitlements - --xml $t 2>/dev/null | plutil -p -)
  security cms -D -i $t/embedded.mobileprovision > prof.plist 2>/dev/null
  n=$(/usr/libexec/PlistBuddy -c "Print :ProvisionedDevices" prof.plist | grep -c "^ " || true)
  bis=$(/usr/libexec/PlistBuddy -c "Print :ExpirationDate" prof.plist)
  echo "$(basename $t): $v ($b), Geräte $n, Profil bis $bis"
  [ "$v" = "$V" ] && [ "$b" = "$B" ] || { echo "  FALSCHE VERSION"; fehler=1; }
  echo "$ent" | grep -q "group.de.theoldphilip.Reisebuch" || { echo "  App Group fehlt"; fehler=1; }
  if [ $t = Payload/Reisebuch.app ]; then
    echo "$ent" | grep -q '"aps-environment" => "production"' || { echo "  aps-environment production fehlt"; fehler=1; }
  fi
done
codesign --verify --deep --strict Payload/Reisebuch.app || fehler=1
codesign -dv --verbose=2 Payload/Reisebuch.app 2>&1 | grep -q "^Authority=Apple Distribution" || { echo "Nicht mit Apple Distribution signiert"; fehler=1; }
[ $fehler = 0 ] || { echo "Prüfung fehlgeschlagen"; exit 1; }

Z=$ROOT/ios/Installation/$V-b$B
mkdir -p $Z
cp ../export/Reisebuch.ipa $Z/Reisebuch-$V-b$B.ipa
cd $Z
shasum -a 256 Reisebuch-$V-b$B.ipa > SHA256.txt
cat SHA256.txt
rm -rf $W
echo "fertig: ios/Installation/$V-b$B"
