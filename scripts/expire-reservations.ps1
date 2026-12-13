
$projectPath = "C:\Users\User\nazzem-backend"

$line = Get-Content "$projectPath\.env.local" |
    Where-Object { $_ -match '^CRON_SECRET=' } |
    Select-Object -First 1

if (-not $line) {
    throw "CRON_SECRET not found"
}

$secret = $line.Substring("CRON_SECRET=".Length).Trim().Trim('"')

Invoke-RestMethod `
    -Method POST `
    -Uri "http://localhost:3000/api/internal/expire-reservations" `
    -Headers @{ Authorization = "Bearer $secret" }
