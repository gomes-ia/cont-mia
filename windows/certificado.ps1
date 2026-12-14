# Ponte com o repositorio de certificados do WINDOWS (token/cartao A3 ou A1 instalado).
# So este script toca na chave: o Node nunca ve a chave privada. Cada uso da chave
# (assinar) faz o Windows/SafeSign pedir o PIN, como nos outros sistemas.
#
# Mantenha este arquivo em ASCII (o Windows PowerShell 5.1 le arquivos sem BOM como ANSI).
#
# Acoes:
#   listar        certificados com chave privada e CNPJ no nome
#   inspecionar   dados do certificado escolhido (sem usar a chave)
#   assinar       assina o infDPS de um XML (XMLDSig enveloped) e grava o resultado
#   assinar-lote  o mesmo para varios arquivos, abrindo a chave uma vez so (-Lote arquivo.json
#                 com [{ "entrada": "...", "saida": "..." }])

param(
  [Parameter(Mandatory = $true)][ValidateSet('listar', 'inspecionar', 'assinar', 'assinar-lote')][string]$Acao,
  [string]$Cnpj = '',
  [string]$Thumbprint = '',
  [string]$Entrada = '',
  [string]$Saida = '',
  [string]$Lote = '',
  [string]$Algoritmo = 'sha256'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'comum.ps1')
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Falhar([string]$mensagem) {
  Write-Output (@{ erro = $mensagem } | ConvertTo-Json -Compress)
  exit 1
}

function Todos-Os-Certificados {
  # X509Store direto: nao depende da unidade Cert:, que some quando o Windows PowerShell
  # e chamado de dentro do PowerShell 7 (PSModulePath herdado) ou de um ambiente conda.
  $loja = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', 'CurrentUser')
  $loja.Open('ReadOnly')
  try { $lista = @($loja.Certificates | Where-Object { $_.HasPrivateKey }) } finally { $loja.Close() }
  return $lista
}

function Achar-Certificado {
  $candidatos = @(Todos-Os-Certificados)
  $achado = $null
  if ($Thumbprint -ne '') {
    $achado = $candidatos | Where-Object { $_.Thumbprint -eq $Thumbprint.ToUpper() } | Select-Object -First 1
  } elseif ($Cnpj -ne '') {
    $achado = $candidatos |
      Where-Object { $_.Subject -match (':' + $Cnpj) } |
      Sort-Object NotAfter -Descending | Select-Object -First 1
  }
  if (-not $achado) { Falhar 'certificado nao encontrado no repositorio do Windows (Pessoal). Informe -Cnpj ou -Thumbprint.' }
  return $achado
}

function Info-Da-Chave($cert) {
  $provedor = 'desconhecido'
  $bits = 0
  $exportavel = $false
  try {
    $k = Chave-Rsa $cert
    if ($k) { $bits = $k.KeySize }
    if ($k -is [System.Security.Cryptography.RSACng]) {
      $provedor = $k.Key.Provider.Provider
      $exportavel = ($k.Key.ExportPolicy -ne 'None')
    } elseif ($k -is [System.Security.Cryptography.RSACryptoServiceProvider]) {
      $provedor = $k.CspKeyContainerInfo.ProviderName
      try { $exportavel = [bool]$k.CspKeyContainerInfo.Exportable } catch { $exportavel = $false }
    }
  } catch { }
  return @{ provedor = $provedor; bits = $bits; exportavel = $exportavel }
}

function Cnpj-Do-Nome($cert) {
  if ($cert.Subject -match ':([0-9]{14})') { return $Matches[1] }
  return $null
}

if ($Acao -eq 'listar') {
  $lista = @(Todos-Os-Certificados | Where-Object { $_.Subject -match ':[0-9]{11,14}' } | ForEach-Object {
    $i = Info-Da-Chave $_
    @{
      titular    = ($_.Subject -replace '^CN=', '' -replace ',.*$', '')
      validoAte  = $_.NotAfter.ToString('o')
      thumbprint = $_.Thumbprint
      provedor   = $i.provedor
      exportavel = $i.exportavel
    }
  })
  Write-Output (ConvertTo-Json -InputObject $lista -Compress -Depth 4)
  exit 0
}

$cert = Achar-Certificado

if ($Acao -eq 'inspecionar') {
  $i = Info-Da-Chave $cert

  $keyUsage = ''
  $eku = @()
  foreach ($e in $cert.Extensions) {
    if ($e -is [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]) { $keyUsage = $e.KeyUsages.ToString() }
    if ($e -is [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]) {
      $eku = @($e.EnhancedKeyUsages | ForEach-Object { $_.FriendlyName })
    }
  }

  # Revogacao fica de fora (NoCheck): evita depender de rede e do PIN neste passo.
  $cadeia = New-Object System.Security.Cryptography.X509Certificates.X509Chain
  $cadeia.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
  $cadeiaOk = $cadeia.Build($cert)
  $status = @($cadeia.ChainStatus | ForEach-Object { $_.Status.ToString() })

  $ehToken = $i.provedor -match 'SafeSign|eToken|Token|Smart|Gemalto|Watchdata|SafeNet|Card|Cartao|PKCS|Athena|Charismathics'

  $resultado = @{
    subject      = $cert.Subject
    issuer       = $cert.Issuer
    thumbprint   = $cert.Thumbprint
    notBefore    = $cert.NotBefore.ToString('o')
    notAfter     = $cert.NotAfter.ToString('o')
    cnpj         = (Cnpj-Do-Nome $cert)
    provedor     = $i.provedor
    bits         = $i.bits
    exportavel   = $i.exportavel
    ehToken      = [bool]$ehToken
    keyUsage     = $keyUsage
    eku          = $eku
    cadeiaOk     = [bool]$cadeiaOk
    cadeiaStatus = $status
    cadeiaTotal  = $cadeia.ChainElements.Count
    pem          = [System.Convert]::ToBase64String($cert.RawData)
  }
  Write-Output (ConvertTo-Json -InputObject $resultado -Compress -Depth 4)
  exit 0
}

Add-Type -AssemblyName System.Security

if ($Acao -eq 'assinar') {
  if ($Entrada -eq '' -or $Saida -eq '') { Falhar 'informe -Entrada e -Saida' }
  try {
    Assinar-Um $cert (Chave-Rsa $cert) $Entrada $Saida $Algoritmo
  } catch {
    Falhar ('nao foi possivel assinar: ' + $_.Exception.Message)
  }
  Write-Output (@{ ok = $true; arquivo = $Saida; algoritmo = $Algoritmo } | ConvertTo-Json -Compress)
  exit 0
}

if ($Acao -eq 'assinar-lote') {
  if ($Lote -eq '') { Falhar 'informe -Lote (arquivo JSON com entrada/saida)' }
  # No Windows PowerShell 5.1 o ConvertFrom-Json devolve a lista como UM objeto; o foreach
  # abaixo precisa de um item por vez (com 2+ notas o caminho saia colado).
  $itens = @(Get-Content -Raw -Encoding UTF8 $Lote | ConvertFrom-Json | ForEach-Object { $_ })
  $rsa = Chave-Rsa $cert        # a mesma chave aberta serve a todas as assinaturas
  $resultados = @()
  foreach ($item in $itens) {
    try {
      Assinar-Um $cert $rsa $item.entrada $item.saida $Algoritmo
      $resultados += @{ entrada = $item.entrada; saida = $item.saida; ok = $true }
    } catch {
      $resultados += @{ entrada = $item.entrada; ok = $false; erro = $_.Exception.Message }
    }
  }
  Write-Output (ConvertTo-Json -InputObject $resultados -Compress -Depth 4)
  exit 0
}
