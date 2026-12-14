import type { Nota } from '../dominio.js';
import { aliquota, bloco, cpfCnpj, dinheiro, idRps, tag } from './util.js';

export const NS_ABRASF = 'http://www.abrasf.org.br/nfse.xsd';

export interface DadosPrestador {
  cnpj: string;
  inscricaoMunicipal: string;
}

/**
 * Monta o GerarNfseEnvio (ABRASF 2.01) NAO assinado.
 * A ordem dos elementos segue exatamente tcInfDeclaracaoPrestacaoServico do XSD
 * embutido no WSDL — XSD usa xs:sequence, ordem trocada = rejeicao.
 */
export function montarGerarNfseEnvio(
  nota: Nota,
  prestador: DadosPrestador,
): { xml: string; id: string } {
  const id = idRps(nota.rps.serie, nota.rps.numero);
  const s = nota.servico;

  const valores = bloco('Valores', [
    tag('ValorServicos', dinheiro(s.valorServicos)),
    tag('ValorDeducoes', dinheiro(s.valorDeducoes)),
    tag('ValorPis', dinheiro(s.valorPis)),
    tag('ValorCofins', dinheiro(s.valorCofins)),
    tag('ValorInss', dinheiro(s.valorInss)),
    tag('ValorIr', dinheiro(s.valorIr)),
    tag('ValorCsll', dinheiro(s.valorCsll)),
    tag('OutrasRetencoes', dinheiro(s.outrasRetencoes)),
    tag('ValorIss', dinheiro(s.valorIss)),
    tag('Aliquota', aliquota(s.aliquota)),
    tag('DescontoIncondicionado', dinheiro(s.descontoIncondicionado)),
    tag('DescontoCondicionado', dinheiro(s.descontoCondicionado)),
  ]);

  const servico = bloco('Servico', [
    valores,
    tag('IssRetido', s.issRetido),
    tag('ResponsavelRetencao', s.responsavelRetencao),
    tag('ItemListaServico', s.itemListaServico),
    tag('CodigoCnae', s.codigoCnae),
    tag('CodigoTributacaoMunicipio', s.codigoTributacaoMunicipio),
    tag('Discriminacao', s.discriminacao),
    tag('CodigoMunicipio', s.codigoMunicipio),
    tag('ExigibilidadeISS', s.exigibilidadeISS),
    tag('MunicipioIncidencia', s.municipioIncidencia),
    tag('NumeroProcesso', s.numeroProcesso),
  ]);

  const t = nota.tomador;
  const tomador = bloco('Tomador', [
    bloco('IdentificacaoTomador', [
      cpfCnpj(t.cpfCnpj),
      tag('InscricaoMunicipal', t.inscricaoMunicipal),
    ]),
    tag('RazaoSocial', t.razaoSocial),
    bloco('Endereco', [
      tag('Endereco', t.endereco?.endereco),
      tag('Numero', t.endereco?.numero),
      tag('Complemento', t.endereco?.complemento),
      tag('Bairro', t.endereco?.bairro),
      tag('CodigoMunicipio', t.endereco?.codigoMunicipio),
      tag('Uf', t.endereco?.uf),
      tag('Cep', t.endereco?.cep),
    ]),
    bloco('Contato', [
      tag('Telefone', t.contato?.telefone),
      tag('Email', t.contato?.email),
    ]),
  ]);

  const infDeclaracao =
    `<InfDeclaracaoPrestacaoServico Id="${id}">` +
    bloco('Rps', [
      bloco('IdentificacaoRps', [
        tag('Numero', nota.rps.numero),
        tag('Serie', nota.rps.serie),
        tag('Tipo', nota.rps.tipo),
      ]),
      tag('DataEmissao', nota.dataEmissao),
      tag('Status', 1), // 1 = Normal
    ]) +
    tag('Competencia', nota.competencia) +
    servico +
    bloco('Prestador', [
      cpfCnpj(prestador.cnpj),
      tag('InscricaoMunicipal', prestador.inscricaoMunicipal),
    ]) +
    tomador +
    tag('RegimeEspecialTributacao', nota.regimeEspecialTributacao) +
    tag('OptanteSimplesNacional', nota.optanteSimplesNacional) +
    tag('IncentivoFiscal', nota.incentivoFiscal) +
    `</InfDeclaracaoPrestacaoServico>`;

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<GerarNfseEnvio xmlns="${NS_ABRASF}">` +
    `<Rps>${infDeclaracao}</Rps>` +
    `</GerarNfseEnvio>`;

  return { xml, id };
}
