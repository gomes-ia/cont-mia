import { mkdirSync, writeFileSync } from 'node:fs';
import forge from 'node-forge';

/**
 * Gera um .pfx AUTOASSINADO so para exercitar o pipeline (montagem + assinatura
 * + verificacao local) sem depender do e-CNPJ real.
 *
 * NAO serve para transmitir: a prefeitura exige certificado ICP-Brasil.
 */
const CAMINHO = 'certs/teste-autoassinado.pfx';
const SENHA = 'teste';

const chaves = forge.pki.rsa.generateKeyPair(2048);
const cert = forge.pki.createCertificate();
cert.publicKey = chaves.publicKey;
cert.serialNumber = '01';
cert.validity.notBefore = new Date();
cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);

const titular = [
  { name: 'commonName', value: 'EMISSOR IA TESTE:00000000000000' },
  { name: 'countryName', value: 'BR' },
  { shortName: 'ST', value: 'SP' },
  { name: 'localityName', value: 'Piratininga' },
  { name: 'organizationName', value: 'TESTE - NAO ICP-BRASIL' },
];
cert.setSubject(titular);
cert.setIssuer(titular);
cert.sign(chaves.privateKey, forge.md.sha256.create());

const p12 = forge.pkcs12.toPkcs12Asn1(chaves.privateKey, [cert], SENHA, {
  algorithm: '3des',
});

mkdirSync('certs', { recursive: true });
writeFileSync(CAMINHO, Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary'));

console.log(`Certificado de TESTE gerado: ${CAMINHO}`);
console.log(`Senha: ${SENHA}`);
console.log('\nAponte no .env para testar o pipeline:');
console.log(`  CERT_PFX_CAMINHO=${CAMINHO}`);
console.log(`  CERT_PFX_SENHA=${SENHA}`);
console.log('\nLembre-se: serve apenas para dry-run. Transmitir exige e-CNPJ A1 ICP-Brasil.');
