import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateXML } from 'xmllint-wasm';

const PASTA_XSD = join('wsdl', 'nacional-v102', 'xsd', '1.02');

export interface ResultadoXsd {
  valido: boolean;
  erros: string[];
}

/**
 * Valida um DPS contra os esquemas OFICIAIS 1.02 (baixados do portal da NFS-e).
 * O esquema principal inclui os demais (tiposComplexos, tiposSimples, xmldsig),
 * que sao pre-carregados para a resolucao dos xs:include / xs:import.
 */
export async function validarDpsXsd(xml: string): Promise<ResultadoXsd> {
  const arquivos = readdirSync(PASTA_XSD).filter((a) => a.endsWith('.xsd'));
  const ler = (nome: string): { fileName: string; contents: string } => ({
    fileName: nome,
    contents: readFileSync(join(PASTA_XSD, nome), 'utf8'),
  });

  const principal = 'DPS_v1.02.xsd';
  if (!arquivos.includes(principal)) {
    throw new Error(`Esquema ${principal} nao encontrado em ${PASTA_XSD}`);
  }

  const resultado = await validateXML({
    xml: [{ fileName: 'dps.xml', contents: xml }],
    schema: [ler(principal)],
    preload: arquivos.filter((a) => a !== principal).map(ler),
  });

  return {
    valido: resultado.valid,
    erros: resultado.errors.map((e) => e.message),
  };
}
