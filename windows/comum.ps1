# Funcoes compartilhadas por certificado.ps1 e enviar.ps1 (mantenha em ASCII).
Add-Type -AssemblyName System.Security

function Chave-Rsa($cert) {
  return [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
}

# Assina o infDPS de um arquivo e grava a saida. $rsa ja vem aberto (PIN no primeiro uso).
function Assinar-Um($cert, $rsa, [string]$entrada, [string]$saida, [string]$algoritmo) {
  $xml = New-Object System.Xml.XmlDocument
  $xml.PreserveWhitespace = $true
  $xml.Load((Resolve-Path $entrada).Path)

  $inf = $xml.GetElementsByTagName('infDPS') | Select-Object -First 1
  if (-not $inf) { throw 'elemento infDPS nao encontrado no XML' }
  $id = $inf.GetAttribute('Id')
  if ($id -eq '') { throw 'infDPS sem atributo Id' }

  if ($algoritmo -eq 'sha1') {
    $metodoAssinatura = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
    $metodoDigest = 'http://www.w3.org/2000/09/xmldsig#sha1'
  } else {
    $metodoAssinatura = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
    $metodoDigest = 'http://www.w3.org/2001/04/xmlenc#sha256'
  }

  $assinador = New-Object System.Security.Cryptography.Xml.SignedXml($xml)
  $assinador.SigningKey = $rsa
  $assinador.SignedInfo.SignatureMethod = $metodoAssinatura
  $assinador.SignedInfo.CanonicalizationMethod = [System.Security.Cryptography.Xml.SignedXml]::XmlDsigCanonicalizationUrl

  $ref = New-Object System.Security.Cryptography.Xml.Reference
  $ref.Uri = '#' + $id
  $ref.DigestMethod = $metodoDigest
  $ref.AddTransform((New-Object System.Security.Cryptography.Xml.XmlDsigEnvelopedSignatureTransform))
  $ref.AddTransform((New-Object System.Security.Cryptography.Xml.XmlDsigC14NTransform))
  $assinador.AddReference($ref)

  $info = New-Object System.Security.Cryptography.Xml.KeyInfo
  $info.AddClause((New-Object System.Security.Cryptography.Xml.KeyInfoX509Data($cert)))
  $assinador.KeyInfo = $info

  $assinador.ComputeSignature()   # aqui o Windows/SafeSign pede o PIN, se for token

  [void]$xml.DocumentElement.AppendChild($xml.ImportNode($assinador.GetXml(), $true))
  # O Sistema Nacional exige a declaracao de codificacao (E1229); a assinatura cobre so o infDPS.
  $corpoXml = $xml.OuterXml
  if (-not $corpoXml.StartsWith('<?xml')) { $corpoXml = '<?xml version="1.0" encoding="UTF-8"?>' + $corpoXml }
  [System.IO.File]::WriteAllText($saida, $corpoXml, (New-Object System.Text.UTF8Encoding($false)))
}

