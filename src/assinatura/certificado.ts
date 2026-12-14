import { readFileSync } from 'node:fs';
import forge from 'node-forge';

export interface Certificado {
  chavePrivadaPem: string;
  certificadoPem: string;
  /** DER em base64, do jeito que vai dentro de <X509Certificate> */
  certificadoBase64: string;
  titular: string;
  validoDe: Date;
  validoAte: Date;
  /** quantos certificados o .pfx traz (titular + cadeia de intermediarias) */
  totalNoPfx: number;
}

/** Le um .pfx/.p12 (e-CNPJ A1) e extrai chave privada + certificado do titular. */
export function carregarPfx(caminho: string, senha: string): Certificado {
  let conteudo: Buffer;
  try {
    conteudo = readFileSync(caminho);
  } catch {
    throw new Error(
      `Certificado nao encontrado em "${caminho}". Ajuste CERT_PFX_CAMINHO no .env ` +
        `ou gere um de teste com: npm run gerar-cert-teste`,
    );
  }

  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(conteudo.toString('binary')));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, senha);
  } catch (erro) {
    throw new Error(
      `Falha ao abrir o certificado (senha errada ou arquivo corrompido): ${(erro as Error).message}`,
    );
  }

  const OID_CHAVE_CIFRADA: string = forge.pki.oids.pkcs8ShroudedKeyBag!;
  const OID_CHAVE: string = forge.pki.oids.keyBag!;
  const OID_CERT: string = forge.pki.oids.certBag!;

  const chaves: forge.pkcs12.Bag[] = [
    ...(p12.getBags({ bagType: OID_CHAVE_CIFRADA })[OID_CHAVE_CIFRADA] ?? []),
    ...(p12.getBags({ bagType: OID_CHAVE })[OID_CHAVE] ?? []),
  ];
  const chave = chaves.find((b: forge.pkcs12.Bag) => b.key)?.key as
    | forge.pki.rsa.PrivateKey
    | undefined;
  if (!chave) throw new Error('Chave privada nao encontrada dentro do .pfx');

  const certBags: forge.pkcs12.Bag[] = p12.getBags({ bagType: OID_CERT })[OID_CERT] ?? [];
  const certificados = certBags
    .map((b: forge.pkcs12.Bag) => b.cert)
    .filter((c): c is forge.pki.Certificate => Boolean(c));
  if (certificados.length === 0) throw new Error('Certificado nao encontrado dentro do .pfx');

  // Em .pfx da ICP-Brasil vem a cadeia inteira. O certificado do titular e o
  // unico cuja chave publica casa com a chave privada.
  const certificado =
    certificados.find((c) => {
      const publica = c.publicKey as forge.pki.rsa.PublicKey;
      return publica?.n !== undefined && publica.n.compareTo(chave.n) === 0;
    }) ?? certificados[0]!;

  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(certificado)).getBytes();

  return {
    chavePrivadaPem: forge.pki.privateKeyToPem(chave),
    certificadoPem: forge.pki.certificateToPem(certificado),
    certificadoBase64: forge.util.encode64(der),
    titular:
      certificado.subject.getField('CN')?.value ??
      certificado.subject.attributes
        .map((a: forge.pki.CertificateField) => String(a.value))
        .join(', '),
    validoDe: certificado.validity.notBefore,
    validoAte: certificado.validity.notAfter,
    totalNoPfx: certificados.length,
  };
}

export function avisarValidade(cert: Certificado): void {
  const agora = new Date();
  if (agora > cert.validoAte) {
    throw new Error(
      `Certificado VENCIDO em ${cert.validoAte.toLocaleDateString('pt-BR')}. Renove antes de emitir.`,
    );
  }
  const diasRestantes = Math.floor(
    (cert.validoAte.getTime() - agora.getTime()) / 86_400_000,
  );
  if (diasRestantes <= 30) {
    console.warn(`AVISO: certificado vence em ${diasRestantes} dia(s).`);
  }
}
