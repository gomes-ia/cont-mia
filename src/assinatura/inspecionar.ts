import forge from 'node-forge';
import type { Certificado } from './certificado.js';

export type Nivel = 'ok' | 'aviso' | 'erro';

export interface Verificacao {
  nivel: Nivel;
  item: string;
  detalhe: string;
}

export interface Relatorio {
  verificacoes: Verificacao[];
  cnpjNoCertificado: string | undefined;
}

/** OID 2.16.76.1.3.3 (CNPJ do titular em certificados ICP-Brasil de pessoa juridica), em DER. */
const OID_CNPJ_ICP = Buffer.from([0x06, 0x07, 0x60, 0x4c, 0x01, 0x03, 0x03]);

/** CNPJ do titular: do campo OID 2.16.76.1.3.3 ou, na falta, do CN ("NOME:00000000000000"). */
export function extrairCnpj(certificado: Certificado): string | undefined {
  const der = Buffer.from(certificado.certificadoBase64, 'base64');
  const posicao = der.indexOf(OID_CNPJ_ICP);
  if (posicao >= 0) {
    const trecho = der.subarray(posicao + OID_CNPJ_ICP.length, posicao + OID_CNPJ_ICP.length + 40).toString('latin1');
    const achado = /[0-9]{14}/.exec(trecho);
    if (achado) return achado[0];
  }
  const cn = /:([0-9]{14})$/.exec(certificado.titular);
  return cn?.[1];
}

function dias(de: Date, ate: Date): number {
  return Math.floor((ate.getTime() - de.getTime()) / 86_400_000);
}

export function inspecionar(
  certificado: Certificado,
  cnpjEsperado: string | undefined,
  agora: Date = new Date(),
): Relatorio {
  const v: Verificacao[] = [];
  const cert = forge.pki.certificateFromPem(certificado.certificadoPem);
  const add = (nivel: Nivel, item: string, detalhe: string): void => {
    v.push({ nivel, item, detalhe });
  };

  add('ok', 'Titular', certificado.titular);

  // CNPJ
  const cnpj = extrairCnpj(certificado);
  if (cnpj === undefined) {
    add('erro', 'CNPJ no certificado', 'nao encontrei o CNPJ (OID 2.16.76.1.3.3 nem sufixo ":CNPJ" no nome)');
  } else if (cnpjEsperado === undefined) {
    add('aviso', 'CNPJ no certificado', `${cnpj} (PRESTADOR_CNPJ nao esta no .env para comparar)`);
  } else if (cnpj === cnpjEsperado) {
    add('ok', 'CNPJ no certificado', `${cnpj} = CNPJ do prestador`);
  } else {
    add('erro', 'CNPJ no certificado', `${cnpj} NAO e o do prestador (${cnpjEsperado}). O sistema nacional vai recusar.`);
  }

  // validade
  const restantes = dias(agora, certificado.validoAte);
  const ate = certificado.validoAte.toLocaleDateString('pt-BR');
  if (agora < certificado.validoDe) {
    add('erro', 'Validade', `ainda nao vale (inicio em ${certificado.validoDe.toLocaleDateString('pt-BR')})`);
  } else if (restantes < 0) {
    add('erro', 'Validade', `VENCIDO em ${ate}`);
  } else if (restantes <= 30) {
    add('aviso', 'Validade', `vence em ${restantes} dia(s), ${ate}. Renove antes disso.`);
  } else {
    add('ok', 'Validade', `ate ${ate} (${restantes} dias)`);
  }

  // emissor
  const emissor = cert.issuer.attributes.map((a: forge.pki.CertificateField) => String(a.value)).join(' / ');
  const autoassinado = cert.isIssuer(cert);
  if (autoassinado) {
    add('erro', 'Emissor', 'AUTOASSINADO. A prefeitura/sistema nacional exige certificado ICP-Brasil.');
  } else if (/icp-brasil/i.test(emissor)) {
    add('ok', 'Emissor', `${emissor} (cadeia ICP-Brasil)`);
  } else {
    add('aviso', 'Emissor', `${emissor}. Nao reconheci como ICP-Brasil pelo nome; confirme com quem vendeu o certificado.`);
  }

  // chave
  const bits = (cert.publicKey as forge.pki.rsa.PublicKey).n.bitLength();
  add(bits >= 2048 ? 'ok' : 'erro', 'Chave RSA', `${bits} bits${bits >= 2048 ? '' : ' (minimo aceito: 2048)'}`);

  // usos
  const ku = cert.getExtension('keyUsage') as { digitalSignature?: boolean; nonRepudiation?: boolean } | null;
  if (ku === null) {
    add('aviso', 'Uso da chave', 'sem extensao keyUsage (aceitavel, mas incomum)');
  } else if (ku.digitalSignature === true || ku.nonRepudiation === true) {
    add('ok', 'Uso da chave', 'permite assinatura digital');
  } else {
    add('erro', 'Uso da chave', 'nao permite assinatura digital');
  }
  const eku = cert.getExtension('extKeyUsage') as { clientAuth?: boolean } | null;
  if (eku === null) {
    add('aviso', 'Autenticacao TLS', 'sem extKeyUsage; o envio por API (mTLS) exige clientAuth');
  } else if (eku.clientAuth === true) {
    add('ok', 'Autenticacao TLS', 'serve para autenticar na API (clientAuth)');
  } else {
    add('erro', 'Autenticacao TLS', 'sem clientAuth: nao serve para o envio por API (mTLS)');
  }

  add(
    certificado.totalNoPfx > 1 ? 'ok' : 'aviso',
    'Cadeia no arquivo',
    certificado.totalNoPfx > 1
      ? `${certificado.totalNoPfx} certificados (titular + intermediarias)`
      : 'so o certificado do titular, sem intermediarias (pode exigir a cadeia no envio)',
  );

  return { verificacoes: v, cnpjNoCertificado: cnpj };
}
