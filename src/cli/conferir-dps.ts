import { readFileSync } from 'node:fs';
import { prestadorNacional } from '../config.js';
import { carregarModelos, gerarNota } from '../modelos.js';
import { montarDps } from '../xml/dps-nacional.js';
import { validarDpsXsd } from '../xml/validar-xsd.js';

/**
 * Teste de referencia: pega o XML de uma NFS-e REAL emitida pelo portal, refaz o
 * DPS a partir do seu modelo e compara caractere a caractere.
 *
 * uso: npm run conferir-dps -- "caminho/para/NFSe.xml"
 */

/** Trecho entre <tag ...> e </tag> (inclusive), sem regex. */
function trecho(xml: string, tag: string): string {
  const ini = xml.indexOf(`<${tag}`);
  const fim = xml.indexOf(`</${tag}>`);
  if (ini < 0 || fim < 0) throw new Error(`<${tag}> nao encontrado no XML`);
  return xml.slice(ini, fim + tag.length + 3);
}

/** Texto de <tag>valor</tag> (primeira ocorrencia). */
function valor(xml: string, tag: string): string {
  const abre = `<${tag}>`;
  const ini = xml.indexOf(abre);
  if (ini < 0) throw new Error(`<${tag}> nao encontrado`);
  return xml.slice(ini + abre.length, xml.indexOf(`</${tag}>`, ini));
}

async function principal(): Promise<void> {
  const arquivo = process.argv[2];
  if (arquivo === undefined) throw new Error('informe o XML da NFS-e: npm run conferir-dps -- "caminho.xml"');

  const nfse = readFileSync(arquivo, 'utf8');
  const dpsReal = trecho(nfse, 'DPS');

  const toma = trecho(dpsReal, 'toma');
  const cnpjTomador = valor(toma, 'CNPJ');
  const modelo = carregarModelos().find((m) => m.tomador.cpfCnpj.replace(/[^0-9]/g, '') === cnpjTomador);
  if (modelo === undefined) throw new Error(`nenhum modelo ativo com o tomador ${cnpjTomador}`);

  const dhEmi = valor(dpsReal, 'dhEmi');
  const competencia = valor(dpsReal, 'dCompet').slice(0, 7);
  const gerada = gerarNota(modelo, competencia, 1, dhEmi.slice(0, 10));

  const { xml: dpsNosso } = montarDps(gerada.nota, {
    tpAmb: Number(valor(dpsReal, 'tpAmb')) === 2 ? 2 : 1,
    dhEmi,
    verAplic: valor(dpsReal, 'verAplic'),
    serie: valor(dpsReal, 'serie'),
    nDPS: Number(valor(dpsReal, 'nDPS')),
    prestador: prestadorNacional(),
  });

  console.log(`NFS-e real:  ${arquivo}`);
  console.log(`Modelo:      ${modelo.id} (tomador ${cnpjTomador})`);
  console.log(`DPS real:    nDPS ${valor(dpsReal, 'nDPS')}, serie ${valor(dpsReal, 'serie')}, ${dhEmi}\n`);

  if (dpsNosso === dpsReal) {
    console.log('IDENTICO: o DPS gerado pelo seu sistema e igual, caractere a caractere, ao do portal.');
  } else {
    let i = 0;
    while (i < dpsReal.length && i < dpsNosso.length && dpsReal[i] === dpsNosso[i]) i += 1;
    console.log(`DIFERENTE a partir do caractere ${i}:`);
    console.log(`  portal: ...${dpsReal.slice(Math.max(0, i - 40), i + 80)}`);
    console.log(`  nosso:  ...${dpsNosso.slice(Math.max(0, i - 40), i + 80)}`);
    process.exitCode = 1;
  }

  const real = await validarDpsXsd(dpsReal);
  const nosso = await validarDpsXsd(dpsNosso);
  console.log(`\nValidacao XSD 1.02 (controle) | DPS do portal: ${real.valido ? 'valido' : 'INVALIDO'}`);
  console.log(`Validacao XSD 1.02            | DPS do sistema: ${nosso.valido ? 'valido' : 'INVALIDO'}`);
  for (const erro of [...real.erros.map((e) => `portal: ${e}`), ...nosso.erros.map((e) => `sistema: ${e}`)]) {
    console.log(`  - ${erro}`);
  }
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
