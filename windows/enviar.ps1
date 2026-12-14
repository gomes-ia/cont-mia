# Cliente HTTPS com certificado de cliente (mTLS) pelo repositorio do WINDOWS.
# Serve para o token/cartao A3: o Windows pede o PIN no handshake. O Node nao ve a chave.
#
# Mantenha este arquivo em ASCII (Windows PowerShell 5.1 le arquivos sem BOM como ANSI).
#
# Entrada: -Pedidos arquivo.json com [{ "id": "...", "metodo": "POST|GET|HEAD",
#                                       "url": "...", "corpo": "texto json opcional" }]
# Saida:   um arquivo -Saida (JSON Lines): uma linha por pedido, gravada a medida que cada
#          resposta chega (se o processo cair no meio, o que ja foi enviado fica registrado).

param(
  [Parameter(Mandatory = $true)][string]$Pedidos,
  [Parameter(Mandatory = $true)][string]$Saida,
  [string]$Cnpj = '',
  [string]$Thumbprint = '',
  [int]$TimeoutSegundos = 60
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'comum.ps1')
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Falhar([string]$mensagem) {
  Write-Output (@{ erro = $mensagem } | ConvertTo-Json -Compress)
  exit 1
}

$loja = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', 'CurrentUser')
$loja.Open('ReadOnly')
try { $todos = @($loja.Certificates | Where-Object { $_.HasPrivateKey }) } finally { $loja.Close() }

$cert = $null
if ($Thumbprint -ne '') { $cert = $todos | Where-Object { $_.Thumbprint -eq $Thumbprint.ToUpper() } | Select-Object -First 1 }
elseif ($Cnpj -ne '') { $cert = $todos | Where-Object { $_.Subject -match (':' + $Cnpj) } | Sort-Object NotAfter -Descending | Select-Object -First 1 }
if (-not $cert) { Falhar 'certificado nao encontrado no repositorio do Windows (Pessoal)' }
if ($cert.NotAfter -lt (Get-Date)) { Falhar 'certificado vencido' }

Add-Type -AssemblyName System.Net.Http
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$handler = New-Object System.Net.Http.HttpClientHandler
$handler.ClientCertificateOptions = [System.Net.Http.ClientCertificateOption]::Manual
[void]$handler.ClientCertificates.Add($cert)
# O handler e compartilhado: o handshake (e o PIN do token) acontece uma vez, no pedido de aquecimento.
$cliente = New-Object System.Net.Http.HttpClient($handler, $false)
$cliente.Timeout = [TimeSpan]::FromSeconds($TimeoutSegundos)

[System.IO.File]::WriteAllText($Saida, '', (New-Object System.Text.UTF8Encoding($false)))
$lista = @(Get-Content -Raw -Encoding UTF8 $Pedidos | ConvertFrom-Json | ForEach-Object { $_ })

# ASSINATURA (se o pedido trouxer dpsEntrada/dpsSaida): assina cada DPS aqui, no mesmo processo
# do envio, para o Windows pedir o PIN UMA vez so. Falha ao assinar = nada e enviado desse pedido.
$falhasAssinatura = @{}
$temAssinar = @($lista | Where-Object { $_.dpsEntrada }).Count -gt 0
if ($temAssinar) {
  $algo = 'sha256'
  $primeiroAlgo = @($lista | Where-Object { $_.algoritmo } | Select-Object -First 1)
  if ($primeiroAlgo.Count -gt 0) { $algo = [string]$primeiroAlgo[0].algoritmo }
  $rsa = Chave-Rsa $cert
  foreach ($p in $lista) {
    if (-not $p.dpsEntrada) { continue }
    try {
      Assinar-Um $cert $rsa $p.dpsEntrada $p.dpsSaida $algo
      $xmlAssinado = [System.IO.File]::ReadAllText($p.dpsSaida, (New-Object System.Text.UTF8Encoding($false)))
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($xmlAssinado)
      $ms = New-Object System.IO.MemoryStream
      $gz = New-Object System.IO.Compression.GZipStream($ms, [System.IO.Compression.CompressionMode]::Compress)
      $gz.Write($bytes, 0, $bytes.Length); $gz.Close()
      $b64 = [System.Convert]::ToBase64String($ms.ToArray())
      $p | Add-Member -NotePropertyName corpo -NotePropertyValue ((@{ dpsXmlGZipB64 = $b64 }) | ConvertTo-Json -Compress) -Force
    } catch {
      $falhasAssinatura[[string]$p.id] = $_.Exception.Message
    }
  }
}

# AQUECIMENTO: o primeiro handshake com o certificado faz o Windows pedir o PIN, e o usuario pode
# demorar. Isso nao pode contar no tempo de um POST (uma nota estouraria como "incerta" so porque
# o PIN demorou). Entao a espera pelo PIN acontece aqui, num GET inofensivo e com prazo longo; so
# depois que ele termina (PIN digitado ou recusado) os pedidos de verdade comecam.
if ($lista.Count -gt 0) {
  $alvo = [Uri]$lista[0].url
  $aquecedor = New-Object System.Net.Http.HttpClient($handler, $false)
  $aquecedor.Timeout = [TimeSpan]::FromMinutes(10)
  try {
    $r0 = $aquecedor.GetAsync($alvo.GetLeftPart([System.UriPartial]::Authority) + "/").GetAwaiter().GetResult()
    [void]$r0.Dispose()
  } catch { }
}

$pendDanfse = @()
foreach ($p in $lista) {
  $linha = @{ id = $p.id; metodo = $p.metodo; url = $p.url }
  if ($falhasAssinatura.ContainsKey([string]$p.id)) {
    $linha.erroAssinatura = $falhasAssinatura[[string]$p.id]
    [System.IO.File]::AppendAllText($Saida, ((ConvertTo-Json -InputObject $linha -Compress -Depth 4) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    continue
  }
  try {
    $req = New-Object System.Net.Http.HttpRequestMessage((New-Object System.Net.Http.HttpMethod($p.metodo)), $p.url)
    $req.Headers.Accept.Add((New-Object System.Net.Http.Headers.MediaTypeWithQualityHeaderValue('application/json')))
    if ($p.corpo) { $req.Content = New-Object System.Net.Http.StringContent($p.corpo, [System.Text.Encoding]::UTF8, 'application/json') }
    $resp = $cliente.SendAsync($req).GetAwaiter().GetResult()
    $linha.status = [int]$resp.StatusCode
    $linha.corpo = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $linha.tipo = [string]$resp.Content.Headers.ContentType
    $linha.local = if ($resp.Headers.Location) { [string]$resp.Headers.Location } else { $null }

    # DANFSe oficial: guarda para baixar depois, em rodadas (ver depois do laco)
    if ($p.danfseBase -and $p.danfseSaida -and $linha.status -eq 201) {
      try {
        $chaveAcesso = [string](($linha.corpo | ConvertFrom-Json).chaveAcesso)
        if ($chaveAcesso) { $pendDanfse += @{ id = [string]$p.id; url = ($p.danfseBase.TrimEnd('/') + '/' + $chaveAcesso); saida = [string]$p.danfseSaida } }
      } catch { }
    }
  } catch {
    # Depois de um POST, falha de rede significa que NAO sabemos se a nota foi gerada.
    $linha.erroRede = $_.Exception.Message
    $linha.ambiguo = ($p.metodo -eq 'POST')
  }
  [System.IO.File]::AppendAllText($Saida, ((ConvertTo-Json -InputObject $linha -Compress -Depth 4) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
}

# DANFSe oficial (PDF): depois que TODAS as notas foram enviadas, tenta baixar o PDF de cada uma em
# ate 3 rodadas (o servico do governo oscila). Resultado em linhas extras (soDanfse).
$restantes = @($pendDanfse)
$motivos = @{}
for ($rodada = 1; $rodada -le 3 -and $restantes.Count -gt 0; $rodada++) {
  Start-Sleep -Seconds (2 * $rodada)
  $proximos = @()
  foreach ($d in $restantes) {
    try {
      $rd = $cliente.GetAsync($d.url).GetAwaiter().GetResult()
      if ([int]$rd.StatusCode -eq 200 -and ([string]$rd.Content.Headers.ContentType) -match 'pdf') {
        [System.IO.File]::WriteAllBytes($d.saida, $rd.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult())
        $motivos[$d.id] = 'ok'
      } else { $motivos[$d.id] = 'HTTP ' + [int]$rd.StatusCode; $proximos += $d }
    } catch { $motivos[$d.id] = 'erro de rede'; $proximos += $d }
  }
  $restantes = @($proximos)
}
foreach ($d in $pendDanfse) {
  $o = @{ id = $d.id; soDanfse = $true; danfse = [string]$motivos[$d.id] }
  [System.IO.File]::AppendAllText($Saida, ((ConvertTo-Json -InputObject $o -Compress) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
}

Write-Output (@{ ok = $true; pedidos = $lista.Count; saida = $Saida } | ConvertTo-Json -Compress)
exit 0
