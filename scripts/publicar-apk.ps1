$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $releaseVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $branch = (git branch --show-current)
    $commit = (git rev-parse HEAD)
    if ($branch -ne 'fix/apresentacao-final' -or (git status --porcelain --untracked-files=normal)) {
        throw 'Abra a branch fix/apresentacao-final com as alteracoes salvas no Git.'
    }
    $eas = @('--yes', 'eas-cli@24.3.0')
    git push -u origin $branch
    $published = $LASTEXITCODE -eq 0
    if (!$published) { Write-Warning 'Push pendente. O Expo ainda pode compilar o codigo local.' }

    if ($published) {
        $hook = $env:CALORIQ_RENDER_DEPLOY_HOOK
        if (!$hook) {
            $secret = Read-Host 'Deploy Hook do CaloriQ no Render (Enter para pular se o deploy ja estiver configurado)' -AsSecureString
            $hook = [Net.NetworkCredential]::new('', $secret).Password
        }
        if ($hook) {
            try {
                $url = [UriBuilder]::new($hook)
                if ($url.Scheme -ne 'https' -or $url.Host -ne 'api.render.com' -or $url.Path -notmatch '^/deploy/srv-[a-zA-Z0-9-]+$' -or $url.Query -notmatch '[?&]key=') {
                    throw 'Hook invalido'
                }
                $url.Query = $url.Query.TrimStart('?') + '&ref=' + $commit
                Invoke-RestMethod -Method Post -Uri $url.Uri -TimeoutSec 30 | Out-Null
                Write-Host 'Deploy solicitado no Render.'
            } catch { Write-Warning 'O Render nao confirmou o pedido de deploy. O build do APK vai continuar.' }
        }
    }

    & npx.cmd @eas whoami
    if ($LASTEXITCODE -ne 0) {
        & npx.cmd @eas login
        if ($LASTEXITCODE -ne 0) { throw 'O Expo precisa de uma sessao autenticada.' }
    }
    Write-Host 'Gerando o APK no perfil preview. O terminal aguarda o build.'
    $json = & npx.cmd @eas build --platform android --profile preview --wait --json --non-interactive
    if ($LASTEXITCODE -ne 0) { throw 'O EAS nao concluiu o build. Confira o erro acima.' }
    $build = @((($json -join [Environment]::NewLine) | ConvertFrom-Json))[0]
    $artifact = $build.artifacts.applicationArchiveUrl
    if (!$artifact) { $artifact = $build.artifacts.buildUrl }
    if (!$artifact -or $build.status -ne 'FINISHED') { throw 'Build sem artefato concluido.' }
    $output = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) ("CaloriQ-$releaseVersion-" + $build.id + '.apk')
    Invoke-WebRequest -UseBasicParsing -Uri $artifact -OutFile "$output.part"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead("$output.part")
    try {
        if (!$archive.GetEntry('AndroidManifest.xml') -or !$archive.GetEntry('classes.dex')) { throw 'Download incompleto ou formato diferente de APK.' }
    } finally { $archive.Dispose() }
    Move-Item -LiteralPath "$output.part" -Destination $output -Force
    Write-Host "APK salvo em $output"
    try {
        $health = Invoke-RestMethod 'https://caloriq-api-j61f.onrender.com/health' -TimeoutSec 90
        $health | Select-Object version,database,googleConfigured,passwordResetConfigured | Format-List
        if ($health.version -ne $releaseVersion -or $health.database -ne 'connected' -or !$health.googleConfigured -or !$health.passwordResetConfigured) {
            Write-Warning 'APK gerado. A API de producao ainda tem pendencias de versao ou configuracao.'
        }
    } catch { Write-Warning 'APK gerado. A disponibilidade da API nao foi confirmada.' }
} finally { Pop-Location }
