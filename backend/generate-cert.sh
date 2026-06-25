#!/usr/bin/env bash
# Generate a self-signed RSA key + certificate for the Salesforce Connected App.
# Upload server.crt to the Connected App → "Use digital signatures" section.
# Keep server.key private – never commit it.
set -e

mkdir -p certs

openssl genrsa -out certs/server.key 2048
openssl req -new -x509 -days 3650 \
  -key certs/server.key \
  -out certs/server.crt \
  -subj "/CN=SFAgent/O=MyOrg/C=US"

echo "✅  certs/server.key  – private key (set SF_PRIVATE_KEY_PATH=./certs/server.key)"
echo "✅  certs/server.crt  – upload this to your Salesforce Connected App"
