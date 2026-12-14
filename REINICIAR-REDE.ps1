<#
 ContMia: reinicia o app ABERTO PARA A REDE LOCAL (LAN).
 Qualquer aparelho da casa (computador, celular) acessa por http://<IP desta maquina>:5757
 e entra com usuario e senha. Fora da LAN (internet, VPN) nao entra.

 uso:  .\REINICIAR-REDE.ps1
       (se o Windows bloquear scripts:  powershell -ExecutionPolicy Bypass -File .\REINICIAR-REDE.ps1)
#>
param([int]$Porta = 5757)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$nomeRegra = "ContMia $Porta"

# 1) para o app que estiver rodando nesta porta (so se for o ContMia)
$con = Get-NetTCPConnection -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($con) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($con.OwningProcess)"
  if ($proc.CommandLine -match 'servidor\.ts|painel') {
    Write-Host "Parando o app atual (PID $($con.OwningProcess))..." -ForegroundColor Yellow
    taskkill /T /F /PID $con.OwningProcess | Out-Null
    Start-Sleep -Seconds 2
  } else {
    Write-Host "A porta $Porta esta em uso por outro programa, nao pelo ContMia. Nada foi alterado." -ForegroundColor Red
    Write-Host $proc.CommandLine
    exit 1
  }
}

# 2) firewall: libera a porta SO para a rede local (LocalSubnet), perfil Privado
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$regra = Get-NetFirewallRule -DisplayName $nomeRegra -ErrorAction SilentlyContinue
if (-not $regra) {
  if ($admin) {
    New-NetFirewallRule -DisplayName $nomeRegra -Direction Inbound -Protocol TCP -LocalPort $Porta -Action Allow -Profile Private -RemoteAddress LocalSubnet | Out-Null
    Write-Host "Regra de firewall criada (so rede local)." -ForegroundColor Green
  } else {
    Write-Host "ATENCAO: nao existe regra de firewall para a porta $Porta. Rode este script UMA vez como Administrador." -ForegroundColor Red
  }
} else {
  $alvo = ($regra | Get-NetFirewallAddressFilter).RemoteAddress
  if ($alvo -ne 'LocalSubnet') {
    if ($admin) {
      Set-NetFirewallRule -DisplayName $nomeRegra -RemoteAddress LocalSubnet
      Write-Host "Regra de firewall restrita a rede local." -ForegroundColor Green
    } else {
      Write-Host "Aviso: a regra de firewall ainda aceita qualquer origem do perfil Privado. Rode este script UMA vez como Administrador para restringir a LAN." -ForegroundColor Yellow
    }
  }
}

# 3) inicia o app com a rede ligada, numa janela propria (Ctrl+C nela para parar)
$env:PAINEL_REDE = '1'
$env:PAINEL_PORTA = "$Porta"
Start-Process -FilePath powershell -WorkingDirectory $PSScriptRoot -ArgumentList '-NoExit', '-Command', "`$Host.UI.RawUI.WindowTitle = 'ContMia (rede interna)'; npm run painel"

# 4) espera subir e mostra os enderecos
$no = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 750
  $l = Get-NetTCPConnection -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($l) { $no = $true; break }
}
if (-not $no) { Write-Host "O app nao respondeu a tempo. Veja a janela 'ContMia (rede interna)'." -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "ContMia no ar, aberto para a rede local." -ForegroundColor Green
Write-Host ("Escutando em: " + $l.LocalAddress + ":" + $Porta + $(if ($l.LocalAddress -eq '0.0.0.0') { '  (rede ligada)' } else { '  (ATENCAO: so local!)' }))
$ips = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } | ForEach-Object { $_.IPv4Address.IPAddress }
Write-Host "Enderecos para os outros aparelhos da casa:"
foreach ($ip in $ips) { Write-Host ("   http://" + $ip + ":" + $Porta) -ForegroundColor Cyan }
Write-Host "Nesta maquina: http://localhost:$Porta"
Write-Host "Para parar: Ctrl+C na janela 'ContMia (rede interna)'."
