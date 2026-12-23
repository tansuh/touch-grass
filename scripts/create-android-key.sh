#!/bin/sh
# Creates the key that signs the Android app, once. The build reads it from ~/.touch-grass.
set -eu
umask 077

folder="$HOME/.touch-grass"
if [ -e "$folder" ]; then
  echo "$folder already exists, so nothing was changed." >&2
  exit 1
fi

keytool="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"
# On a Mac without Java, keytool exists but does not work.
if ! "$keytool" -help >/dev/null 2>&1; then
  echo "keytool was not found. Install JDK 17 and set JAVA_HOME to its folder." >&2
  exit 1
fi

# Work in another folder until everything is done, so that a failure leaves nothing behind.
unfinished=$(mktemp -d "$folder.XXXXXX")
trap 'rm -rf "$unfinished"' EXIT
trap 'exit 1' HUP INT TERM

# The password goes through the environment, as other users can see the arguments of a command.
TOUCH_GRASS_PASSWORD=$(openssl rand -hex 24)
export TOUCH_GRASS_PASSWORD
"$keytool" -genkeypair -keystore "$unfinished/release.p12" -storetype PKCS12 \
  -storepass:env TOUCH_GRASS_PASSWORD -alias touch-grass -keyalg RSA -keysize 4096 \
  -validity 10000 -dname "CN=Touch Grass"
printf 'storePassword=%s\n' "$TOUCH_GRASS_PASSWORD" > "$unfinished/signing.properties"
mv "$unfinished" "$folder"

echo "Created the key. Back up both of these files somewhere safe and private:"
echo "  $folder/release.p12"
echo "  $folder/signing.properties"
echo "Without them you cannot update the app on your phone, only uninstall it and start again."
