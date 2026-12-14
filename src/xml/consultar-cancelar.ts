import { bloco, cpfCnpj, tag } from './util.js';
import { NS_ABRASF, type DadosPrestador } from './gerar-nfse.js';

/** ConsultarNfseRpsEnvio: descobre a NFS-e gerada a partir do RPS. */
export function montarConsultarNfsePorRps(
  rps: { numero: number; serie: string; tipo: number },
  prestador: DadosPrestador,
): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<ConsultarNfseRpsEnvio xmlns="${NS_ABRASF}">` +
    bloco('IdentificacaoRps', [
      tag('Numero', rps.numero),
      tag('Serie', rps.serie),
      tag('Tipo', rps.tipo),
    ]) +
    bloco('Prestador', [
      cpfCnpj(prestador.cnpj),
      tag('InscricaoMunicipal', prestador.inscricaoMunicipal),
    ]) +
    `</ConsultarNfseRpsEnvio>`
  );
}

/**
 * CancelarNfseEnvio (precisa ser assinado no elemento InfPedidoCancelamento).
 * CodigoCancelamento: 1=Erro na emissao, 2=Servico nao prestado,
 * 3=Erro de assinatura, 4=Duplicidade da nota, 5=Erro de processamento.
 */
export function montarCancelarNfseEnvio(
  entrada: {
    numeroNfse: number;
    codigoMunicipio: number;
    codigoCancelamento?: number;
  },
  prestador: DadosPrestador,
): { xml: string; id: string } {
  const id = `CANC${entrada.numeroNfse}`;
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<CancelarNfseEnvio xmlns="${NS_ABRASF}">` +
    `<Pedido>` +
    `<InfPedidoCancelamento Id="${id}">` +
    bloco('IdentificacaoNfse', [
      tag('Numero', entrada.numeroNfse),
      cpfCnpj(prestador.cnpj),
      tag('InscricaoMunicipal', prestador.inscricaoMunicipal),
      tag('CodigoMunicipio', entrada.codigoMunicipio),
    ]) +
    tag('CodigoCancelamento', entrada.codigoCancelamento ?? 1) +
    `</InfPedidoCancelamento>` +
    `</Pedido>` +
    `</CancelarNfseEnvio>`;
  return { xml, id };
}
