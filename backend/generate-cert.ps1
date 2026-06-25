# Generate a self-signed RSA key + certificate for the Salesforce Connected App.
# Requires OpenSSL on PATH (ships with Git for Windows: C:\Program Files\Git\usr\bin\openssl.exe)
# Upload server.crt to the Connected App > "Use digital signatures".
# Keep server.key private — never commit it.

$certsDir = Join-Path $PSScriptRoot "certs"
if (-not (Test-Path $certsDir)) { New-Item -ItemType Directory -Path $certsDir | Out-Null }

$keyPath  = Join-Path $certsDir "server.key"
$certPath = Join-Path $certsDir "server.crt"

# Find openssl — Git for Windows ships it
$openssl = (Get-Command openssl -ErrorAction SilentlyContinue)?.Source
if (-not $openssl) {
    $gitOpenssl = "C:\Program Files\Git\usr\bin\openssl.exe"
    if (Test-Path $gitOpenssl) { $openssl = $gitOpenssl }
    else {
        Write-Error "openssl not found. Install Git for Windows or add OpenSSL to PATH."
        exit 1
    }
}

Write-Host "Using OpenSSL: $openssl"

& $openssl genrsa -out $keyPath 2048
& $openssl req -new -x509 -days 3650 `
    -key $keyPath `
    -out $certPath `
    -subj "/CN=SFAgent/O=MyOrg/C=US"

Write-Host ""
Write-Host "Done!"
Write-Host "  server.key  -> set SF_PRIVATE_KEY_PATH=./certs/server.key in .env"
Write-Host "  server.crt  -> upload this to your Salesforce Connected App"
