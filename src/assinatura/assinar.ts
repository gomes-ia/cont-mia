import { SignedXml } from 'xml-crypto';
import type { Certificado } from './certificado.js';

const RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
const SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const C14N_INCLUSIVA = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const C14N_EXCLUSIVA = 'http://www.w3.org/2001/10/xml-exc-c14n#';

export type ModoC14n = 'inclusiva' | 'exclusiva';

export interface OpcoesAssinatura {
  /** local-name do elemento que carrega o atributo Id e sera referenciado */
  elementoReferenciado: string;
  /** local-name do elemento onde a <Signature> sera anexada (irma do referenciado) */
  elementoPai: string;
  certificado: Certificado;
  modoC14n?: ModoC14n;
}

/**
 * Assina no padrao XMLDSig exigido pelo ABRASF: RSA-SHA1, digest SHA1,
 * transforms enveloped-signature + C14N, KeyInfo com X509Certificate.
 *
 * A assinatura e feita no XML ABRASF isolado, ANTES de entrar no envelope SOAP.
 * Isso e proposital: com C14N inclusiva, declaracoes de namespace herdadas de
 * ancestrais entram na forma canonica — assinar dentro do envelope mudaria o
 * digest. O ISSWeb desserializa o parametro e revalida o XML isolado.
 */
export function assinarXml(xml: string, opcoes: OpcoesAssinatura): string {
  const c14n = opcoes.modoC14n === 'exclusiva' ? C14N_EXCLUSIVA : C14N_INCLUSIVA;

  const assinador = new SignedXml({
    privateKey: opcoes.certificado.chavePrivadaPem,
    publicCert: opcoes.certificado.certificadoPem,
    signatureAlgorithm: RSA_SHA1,
    canonicalizationAlgorithm: c14n,
  });

  assinador.addReference({
    xpath: `//*[local-name(.)='${opcoes.elementoReferenciado}']`,
    transforms: [ENVELOPED, c14n],
    digestAlgorithm: SHA1,
  });

  assinador.computeSignature(xml, {
    location: {
      reference: `//*[local-name(.)='${opcoes.elementoPai}']`,
      action: 'append',
    },
  });

  return assinador.getSignedXml();
}

/** Conferencia local: a assinatura fecha com o certificado usado? */
export function verificarAssinatura(
  xmlAssinado: string,
  certificado: Pick<Certificado, 'certificadoPem'>,
): boolean {
  const verificador = new SignedXml({ publicCert: certificado.certificadoPem });
  const inicio = xmlAssinado.indexOf('<Signature');
  const fim = xmlAssinado.lastIndexOf('</Signature>');
  if (inicio === -1 || fim === -1) return false;
  verificador.loadSignature(xmlAssinado.slice(inicio, fim + '</Signature>'.length));
  try {
    return verificador.checkSignature(xmlAssinado);
  } catch {
    return false;
  }
}
