# De onde vêm os campos que faltam

Investigação feita em 17/08/2026 a partir de (a) o WSDL/XSD real de Piratininga e (b) os
esquemas oficiais do padrão nacional (`NFSe-ESQUEMAS_XSD v1.01`, baixados em
`wsdl/nacional/Schemas/1.01/`).

## Conclusão

A tela de emissão do ISSWeb **não é ABRASF 2.01** — é o **layout nacional (DPS v1.01)**.
Todo campo estranho que apareceu ali existe, com o mesmo nome, no `TCInfDPS` oficial.
O webservice que este projeto usa hoje é o **ABRASF legado**, que simplesmente não tem
onde colocar esses campos.

| Campo na tela do ISSWeb | Campo no DPS nacional | Existe no ABRASF 2.01? |
| --- | --- | --- |
| Serviço/Atividade (ex. `170201`) | `serv.cServ.cTribMun` | sim (`CodigoTributacaoMunicipio`) |
| NBS | `serv.cServ.cNBS` | **não** |
| Código Indicador da Operação | `IBSCBS.cIndOp` | **não** |
| Classificação Tributária | `IBSCBS.cClassTrib` | **não** |
| Código de Situação Tributária | `IBSCBS.CST` | **não** |
| Tipo de ente governamental | `IBSCBS.tpEnteGov` | **não** |
| Tipo de operação c/ entes gov. | `IBSCBS.tpOper` | **não** |
| Finalidade da Emissão | `IBSCBS.finNFSe` | **não** |
| Destinatário dos Serviços | `IBSCBS.indDest` | **não** |
| Nota gerada a partir de uma DPS? | `subst` | **não** |
| Local da Prestação | `serv.locPrest.cLocPrestacao` | sim (`CodigoMunicipio`) |
| Alíquota (%) | `valores.trib.tribMun.pAliq` | sim (`Aliquota`) |
| Imposto Retido? / Responsável | `valores.trib.tribMun.tpRetISSQN` | sim (`IssRetido`) |
| PIS/COFINS (CST, BC, alíquotas) | `valores.trib.tribFed.piscofins` | parcial (só `ValorPis`/`ValorCofins`) |
| CP / IR / CSLL | `tribFed.vRetCP` / `vRetIRRF` / `vRetCSLL` | parcial (só valores) |
| **Carga Tributária** | `valores.trib.totTrib` | **não** |
| Discriminação / itens | `serv.cServ.xDescServ` | sim (`Discriminacao`) |

## O que trava a emissão hoje (os dois avisos vermelhos da tela)

No esquema nacional, `totTrib` é **obrigatório** dentro de `valores.trib`:

```
TCTribTotal
  [OBR] vTotTrib      valor aproximado dos tributos
  [OBR] pTotTrib      percentual
  [OBR] indTotTrib    indicador
  [OBR] pTotTribSN    percentual para optante do Simples Nacional
```

É exatamente a "Carga Tributária" que o ISSWeb reclama estar sem configuração e fora de
vigência. Enquanto o cadastro não tiver isso, **nenhuma via emite** — nem portal, nem
integração. Correção no portal: item **Contribuinte → Carga Tributária**, configurar as
atividades e clicar em **Sincronizar** (tabela IBPT vigente desde 01/02/2020).

Atividades citadas no aviso, que são as do cadastro: `10101`, `10301`, `10302`, `10501`,
`80201`. A tela mostrava `170201 - Datilografia...` apenas por ser o primeiro item da
lista — não é necessariamente a atividade certa da nota.

## Estrutura do DPS nacional (referência)

```
TCInfDPS
  [OBR] tpAmb, dhEmi, verAplic, serie, nDPS, dCompet, tpEmit, cLocEmi
  [opc] cMotivoEmisTI, chNFSeRej, subst
  [OBR] prest                      prestador
  [opc] toma, interm               tomador / intermediário
  [OBR] serv                       locPrest, cServ, [comExt, obra, atvEvento, infoCompl]
  [OBR] valores                    vServPrest, [vDescCondIncond, vDedRed], trib
  [opc] IBSCBS                     reforma tributária
```

`trib` = `tribMun` (obrigatório) + `tribFed` (opcional) + `totTrib` (obrigatório).

Observação: vários grupos usam `xs:choice` (ex.: CNPJ **ou** CPF **ou** NIF em
`TCInfoPessoa`) — a marcação "OBR" acima é por elemento, não considera a escolha.

## Caminhos possíveis

**A. Continuar no ABRASF legado** (o que o projeto faz hoje). O servidor completa os
campos nacionais a partir do cadastro do contribuinte. Barato de testar: já temos
credencial válida. O próprio servidor dirá o que falta.

**B. Migrar para o DPS nacional.** Precisa de endpoint. Sondei o servidor de Piratininga
em vários caminhos prováveis de webservice nacional — todos 404. Os candidatos reais são
pedir à Fiorilli o endpoint do "Webservice Nacional", ou o Emissor Nacional
(`sefin.nfse.gov.br`), que hoje rejeita Piratininga por não estar parametrizada
(E0037/E0038/E0039).

Enquanto B não estiver definido, A é o caminho — e o gargalo real é o cadastro de carga
tributária, que vale corrigir de qualquer forma.
