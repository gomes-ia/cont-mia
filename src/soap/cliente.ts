import { escapar, removerDeclaracaoXml } from '../xml/util.js';
import { diagnosticar } from '../rede.js';

export const NS_FIORILLI = 'http://ws.issweb.fiorilli.com.br/';

/** Operacoes do IssWebWS (nomes e soapAction saidos do proprio WSDL). */
export type Operacao =
  | 'gerarNfse'
  | 'recepcionarLoteRps'
  | 'recepcionarLoteRpsSincrono'
  | 'consultarLoteRps'
  | 'consultarNfsePorRps'
  | 'consultarNfsePorFaixa'
  | 'consultarNfseServicoPrestado'
  | 'consultarNfseServicoTomado'
  | 'cancelarNfse'
  | 'substituirNfse';

/**
 * Monta o envelope SOAP 1.1.
 *
 * Detalhe do schema: o namespace da Fiorilli e elementFormDefault="unqualified",
 * entao <username>/<password> vao SEM prefixo e sem namespace. Ja o conteudo
 * ABRASF e qualified e carrega o proprio xmlns default.
 */
export function montarEnvelope(
  operacao: Operacao,
  conteudoAbrasf: string,
  usuario: string,
  senha: string,
): string {
  const corpo = removerDeclaracaoXml(conteudoAbrasf);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ws="${NS_FIORILLI}">` +
    `<soapenv:Header/>` +
    `<soapenv:Body>` +
    `<ws:${operacao}>` +
    corpo +
    `<username>${escapar(usuario)}</username>` +
    `<password>${escapar(senha)}</password>` +
    `</ws:${operacao}>` +
    `</soapenv:Body>` +
    `</soapenv:Envelope>`
  );
}

export interface RespostaHttp {
  status: number;
  xml: string;
}

export async function enviarSoap(
  url: string,
  operacao: Operacao,
  envelope: string,
  timeoutMs: number,
): Promise<RespostaHttp> {
  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=UTF-8',
        // O WSDL declara soapAction com o nome cru da operacao.
        SOAPAction: operacao,
        Accept: 'text/xml, application/soap+xml',
      },
      body: envelope,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (erro) {
    throw new Error(
      `Falha de rede ao chamar ${url}\n  ${diagnosticar(erro)}\n` +
        `  Confira tambem se a URL nao ficou apontando para localhost (vicio do WSDL).`,
      { cause: erro },
    );
  }

  return { status: resposta.status, xml: await resposta.text() };
}
