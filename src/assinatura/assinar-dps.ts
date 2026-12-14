import { SignedXml } from 'xml-crypto';
import type { Certificado } from './certificado.js';

/**
 * Assinatura do DPS (padrao nacional): XMLDSig enveloped sobre o infDPS,
 * referenciado pelo atributo Id, com o certificado no KeyInfo (so X509Certificate).
 * A <Signature> fica como ultimo filho de <DPS>, depois do infDPS.
 */

export type AlgoritmoDps = 'sha256' | 'sha1';

const ALGORITMOS = {
  sha256: {
    assinatura: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    digest: 'http://www.w3.org/2001/04/xmlenc#sha256',
  },
  sha1: {
    assinatura: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    digest: 'http://www.w3.org/2000/09/xmldsig#sha1',
  },
} as const;

const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

export function assinarDps(
  xml: string,
  certificado: Certificado,
  algoritmo: AlgoritmoDps = 'sha256',
): string {
  const alg = ALGORITMOS[algoritmo];

  const assinador = new SignedXml({
    privateKey: certificado.chavePrivadaPem,
    publicCert: certificado.certificadoPem,
    signatureAlgorithm: alg.assinatura,
    canonicalizationAlgorithm: C14N,
  });

  assinador.addReference({
    xpath: "//*[local-name(.)='infDPS']",
    transforms: [ENVELOPED, C14N],
    digestAlgorithm: alg.digest,
  });

  assinador.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='DPS']", action: 'append' },
  });

  return assinador.getSignedXml();
}
