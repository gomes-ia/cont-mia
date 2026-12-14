# emissor-ia

Emissor próprio de NFS-e para **Piratininga/SP**, integrando no **ISSWeb (Fiorilli)** pelo
padrão **ABRASF 2.01** via SOAP.

Empresa: ME optante do Simples Nacional. Piratininga **não** usa o Emissor Público
Nacional — mantém emissor próprio e transmite os dados ao ADN depois. Por isso o alvo
aqui é o webservice municipal, não a API do `sefin.nfse.gov.br`.

> **Atualização (10/12/2026) — leia antes do resto.** Este README foi escrito quando a
> prefeitura informou que Piratininga não usava o Emissor Nacional, e por isso o código mira o
> webservice ISSWeb (ABRASF 2.01). Os DANFSe de novembro/2026 trazem `Ambiente Gerador: 2`
> (Sistema Nacional da NFS-e), DPS nº 1 a 3 e série `70000`: as notas já saem pelo padrão
> nacional. O alvo provável passa a ser a API `sefin.nfse.gov.br` (mTLS + e-CNPJ A1). O código
> ABRASF fica como legado até isso ser decidido. Os modelos em `modelos/` (eSapiens, Orbe,
> Eroprime) já refletem as notas de novembro. Estado completo na memória do projeto.

## Estado atual

| Etapa | Situação |
| --- | --- |
| Montagem do XML ABRASF 2.01 (ordem do `xs:sequence` do XSD real) | pronto |
| Assinatura XMLDSig (RSA-SHA1, enveloped + C14N, KeyInfo X509) | pronto, validada localmente |
| Envelope SOAP 1.1 + credenciais `username`/`password` | pronto |
| Conectividade com o endpoint de Piratininga | testada (WSDL baixado) |
| Transmissão real (`gerarNfse`) | **bloqueada**: falta usuário de webservice |
| Homologação com a Fiorilli | **pendente** |

### Bloqueadores (nenhum é código)

1. **Usuário/senha de contribuinte para webservice** — pedir ao Setor de Tributos de
   Piratininga: (14) 3265-9534 / tributos@piratininga.sp.gov.br. Pergunte se é o mesmo
   login do portal ou um usuário específico de WS.
2. **Liberação do ambiente de homologação da Fiorilli** — (17) 3264-9000.
3. **Certificado e-CNPJ A1 (.pfx)** — enquanto não tiver, use o de teste
   (`npm run gerar-cert-teste`), que só serve para dry-run.
4. **Dados reais no `.env`** — CNPJ, inscrição municipal, e o código de tributação do
   município do seu serviço.

## Painel (padrão nacional)

```bash
npm run painel                 # real: certificado do Windows + API do Sistema Nacional
npm run painel -- --simulado   # só para testar a tela, nada é assinado nem enviado
```

Abre em <http://127.0.0.1:5757>: escolha mês e ano, confira as empresas e valores, **Gerar notas** (monta, valida no
esquema oficial e assina com o token; o Windows pede o PIN) e **Emitir notas**. O ambiente padrão é **treino**; produção
é escolhida de propósito no seletor. Para outro tomador, use o quadro **Outra nota**.

Antes do primeiro uso real: `npm run api-teste` (só consultas, treino, um PIN) para confirmar o caminho e o contrato da API.
Autoteste do fluxo, sem PIN nem rede: `npm run teste-envio`.

## Onde entram login e senha

Duas opções — a padrão é **não guardar nada em disco**:

1. **Deixe `NFSE_WS_USUARIO` / `NFSE_WS_SENHA` vazios no `.env`.** Todo comando que
   transmite pergunta no terminal; a senha aparece como `****` e vive só em memória:

   ```
   Credenciais do ISSWeb (nao sao gravadas em lugar nenhum):
     Usuario: meu_login
     Senha:   *************
   ```

2. **Preencha no `.env`** se não quiser digitar toda vez. O arquivo está no `.gitignore`,
   mas aí a senha fica em texto claro no disco. Use `--perguntar` para forçar a pergunta
   mesmo com o `.env` preenchido.

Em `--dry-run` nada é perguntado — não há transmissão. A cópia de auditoria em `saida/`
sempre grava a senha como `***`.

## Comandos

```bash
npm install                                  # já executado
npm run gerar-cert-teste                     # .pfx autoassinado só para testar o pipeline
npm run testar-acesso -- --producao          # testa credencial no WS (só leitura, não emite)
npm run baixar-wsdl -- --producao            # baixa o WSDL e lista as operações (teste de rede)
npm run emitir -- notas/exemplo.json --dry-run   # monta + assina + salva, sem transmitir
npm run emitir -- notas/minha-nota.json          # transmite (exige credenciais no .env)
npm run consultar -- --numero 1 --serie 1        # localiza a NFS-e gerada a partir do RPS
npm run cancelar -- --nfse 123 --motivo 1        # cancela (pedido assinado)
npm run typecheck
```

Flags `--homologacao` / `--producao` sobrescrevem `NFSE_AMBIENTE` do `.env`.
Todo XML enviado e recebido é gravado em `saida/` com timestamp — sua trilha de auditoria.

## Estrutura

```
src/
  config.ts                  .env validado com zod
  dominio.ts                 schema da nota (JSON de entrada)
  saida.ts                   gravação dos artefatos em saida/
  xml/util.ts                helpers de XML, dinheiro, CPF/CNPJ
  xml/gerar-nfse.ts          GerarNfseEnvio (ABRASF 2.01)
  xml/consultar-cancelar.ts  ConsultarNfseRpsEnvio / CancelarNfseEnvio
  assinatura/certificado.ts  leitura do .pfx (node-forge)
  assinatura/assinar.ts      XMLDSig (xml-crypto) + verificação local
  soap/cliente.ts            envelope SOAP 1.1 e POST
  soap/resposta.ts           interpretação da resposta e das mensagens ABRASF
  cli/                       emitir, consultar, cancelar, gerar-cert-teste, baixar-wsdl
wsdl/                        WSDL de Piratininga (o XSD ABRASF vem embutido nele)
notas/exemplo.json           modelo de nota
```

## Decisões técnicas que não são óbvias

**O `soap:address` do WSDL aponta para `http://localhost:8080`** (JBoss mal configurado
do lado da prefeitura). Nada de gerar stub automático confiando nisso — a URL real vem do
`.env` e é passada explicitamente no POST.

**`username`/`password` vão sem namespace.** O schema da Fiorilli é
`elementFormDefault="unqualified"`, então esses dois elementos são declarados sem prefixo,
enquanto o conteúdo ABRASF é `qualified` e carrega o próprio `xmlns` default.

**A assinatura é feita no XML ABRASF isolado, antes de entrar no envelope SOAP.** Com C14N
inclusiva, declarações de namespace herdadas de ancestrais entram na forma canônica —
assinar depois de embutir mudaria o digest. Se a homologação reclamar da assinatura, troque
`ASSINATURA_C14N=exclusiva` no `.env` antes de mexer em qualquer outra coisa.

**A ordem dos elementos é obrigatória.** `tcInfDeclaracaoPrestacaoServico` é um
`xs:sequence`: ordem trocada = rejeição. O builder segue exatamente o XSD embutido no WSDL
baixado de Piratininga, não a documentação genérica do ABRASF.

**Optante do Simples normalmente não informa `Aliquota`** — quem calcula o ISS é o
município e você recolhe no DAS. O campo existe no schema da nota, mas fica de fora por
padrão. Confirme na homologação antes de preencher.

**Retentativa só no que é idempotente.** O ISSWeb da prefeitura cai de vez em quando
(`ECONNREFUSED` = JBoss reiniciando). `baixar-wsdl` e `consultar` repetem sozinhos, 3
tentativas com espera crescente. **`emitir` e `cancelar` não repetem** — se a requisição
chegou no servidor e só a resposta se perdeu, reenviar geraria nota duplicada. Nesse caso o
CLI manda você conferir primeiro:

```bash
npm run consultar -- --numero 1 --serie 1
```

**HTTP sem TLS na porta 8080.** As credenciais viajam em texto claro no envelope — decisão
da prefeitura, não nossa. Use um usuário dedicado ao WS e não reaproveite senha. A cópia de
auditoria em `saida/` já grava a senha mascarada.

## Roteiro depois da homologação

1. Emitir em homologação, comparar a NFS-e gerada com uma emitida à mão no portal.
2. Persistir a numeração de RPS (hoje o número vem do JSON — precisa de sequencial próprio).
3. Gerar/baixar o DANFSe em PDF.
4. Prazo **01/11/2026**: a Resolução CGSN 191/2026 obriga ME/EPP do Simples a emitir pelo
   padrão nacional. Se Piratininga se parametrizar para os emissores públicos nacionais,
   entra um segundo provedor (`SefinNacional`) atrás da mesma interface — o domínio
   (`dominio.ts`) não muda.
