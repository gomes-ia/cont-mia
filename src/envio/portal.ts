import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { nomeBaseDoArquivo, prefixoDoArquivo } from '../danfse.js';
import type { Perfil } from '../perfis.js';
import { pastaEstadoPerfil } from '../perfis.js';
import { chaveNota, lerEnvios, proximoNumeroDoPortal, salvarEnvios } from './estado.js';
import { nomeUnico, pastaDestino } from './lote.js';

/**
 * Notas emitidas FORA do app (no portal nfse.gov.br, perfis gov.br): o usuario traz o XML (e o PDF)
 * baixados do portal e o app le o numero, a chave e os valores direto do XML (nada de digitar),
 * confere contra o que foi preparado, guarda os arquivos com o nome padrao e marca a nota como emitida.
 */

export interface NotaDoXml {
  nNFSe: string;
  chave: string;
  ambiente: 'producao' | 'treino';
  competencia: string; // AAAA-MM
  emitCnpj: string;
  tomaCnpj: string;
  tomaNome: string;
  valor: number;
}

type No = Record<string, unknown>;
const sub = (o: unknown, k: string): No => ((o as No | undefined)?.[k] ?? {}) as No;
const txt = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);

export function lerNfseXml(xml: string): NotaDoXml {
  let raiz: No;
  try {
    raiz = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false }).parse(xml) as No;
  } catch {
    throw new Error('o arquivo nao e um XML valido');
  }
  const inf = sub(sub(raiz, 'NFSe'), 'infNFSe');
  const dps = sub(sub(inf, 'DPS'), 'infDPS');
  const id = txt(inf['@_Id']);
  const nNFSe = txt(inf.nNFSe);
  if (id === undefined || nNFSe === undefined || Object.keys(dps).length === 0) {
    throw new Error('este XML nao parece uma NFS-e do Emissor Nacional (confira se e o arquivo XML da nota, e nao o PDF)');
  }
  const valor = Number(txt(sub(sub(dps, 'valores'), 'vServPrest').vServ));
  const toma = sub(dps, 'toma');
  const competencia = (txt(dps.dCompet) ?? '').slice(0, 7);
  if (!Number.isFinite(valor) || !/^\d{4}-\d{2}$/.test(competencia)) throw new Error('XML sem valor ou competencia: arquivo incompleto');
  return {
    nNFSe,
    chave: id.replace(/^NFS/, ''),
    ambiente: txt(dps.tpAmb) === '2' ? 'treino' : 'producao',
    competencia,
    emitCnpj: txt(sub(dps, 'prest').CNPJ) ?? txt(sub(inf, 'emit').CNPJ) ?? '',
    tomaCnpj: txt(toma.CNPJ) ?? txt(toma.CPF) ?? '',
    tomaNome: txt(toma.xNome) ?? '',
    valor,
  };
}

export interface ResultadoImportacao {
  nNFSe: string;
  chave: string;
  arquivoXml: string;
  arquivoPdf?: string;
  avisos: string[];
}

export function importarNotaDoPortal(
  perfil: Perfil,
  entrada: { xml: string; pdf?: Buffer; modeloId: string; esperado?: { valor: number; cnpjTomador: string; competencia: string }; copiar?: { xml: string; pdf?: string } },
): ResultadoImportacao {
  const n = lerNfseXml(entrada.xml);
  if (n.emitCnpj !== perfil.empresa.cnpj) throw new Error(`esta nota e do CNPJ ${n.emitCnpj}, e nao do CNPJ deste usuario (${perfil.empresa.cnpj})`);

  const pasta = pastaEstadoPerfil(perfil.id);
  const estado = lerEnvios(pasta);
  const chave = chaveNota(n.ambiente, n.competencia, entrada.modeloId);
  const anterior = estado.notas[chave];
  if (anterior?.situacao === 'gerada') throw new Error(`este cliente ja tem a nota ${anterior.nNFSe ?? ''} registrada em ${n.competencia}`);
  for (const outra of Object.values(estado.notas)) {
    if (outra.situacao === 'gerada' && outra.nNFSe === n.nNFSe && outra.ambiente === n.ambiente) {
      throw new Error(`a nota numero ${n.nNFSe} ja esta registrada (${outra.cliente ?? outra.modeloId} ${outra.competencia})`);
    }
  }

  const avisos: string[] = [];
  const e = entrada.esperado;
  if (e !== undefined) {
    if (n.tomaCnpj !== e.cnpjTomador) throw new Error(`o tomador da nota (${n.tomaNome}, ${n.tomaCnpj}) nao e o cliente selecionado`);
    if (Math.abs(n.valor - e.valor) > 0.005) avisos.push(`valor da nota R$ ${n.valor.toFixed(2)} diferente do preparado (R$ ${e.valor.toFixed(2)})`);
    if (n.competencia !== e.competencia) avisos.push(`competencia da nota ${n.competencia} diferente da selecionada (${e.competencia})`);
  }
  const esperadoNumero = proximoNumeroDoPortal(estado);
  const jaTemNotas = Object.values(estado.notas).some((x) => x.ambiente === 'producao' && x.situacao === 'gerada');
  if (jaTemNotas && Number(n.nNFSe) !== esperadoNumero) {
    avisos.push(`numero ${n.nNFSe}: o esperado pela sequencia era ${esperadoNumero}`);
  }

  // arquivos com o nome padrao (ou, na importacao de notas antigas, apontando para onde ja estao)
  let arquivoXml: string;
  let arquivoPdf: string | undefined;
  if (entrada.copiar !== undefined) {
    arquivoXml = entrada.copiar.xml;
    arquivoPdf = entrada.copiar.pdf;
  } else {
    const destino = pastaDestino(perfil, n.ambiente, n.competencia);
    mkdirSync(destino, { recursive: true });
    const base = nomeUnico(destino, nomeBaseDoArquivo(prefixoDoArquivo(perfil.empresa.razaoSocial), n.tomaNome || entrada.modeloId, n.competencia));
    arquivoXml = join(destino, `${base}.xml`);
    writeFileSync(arquivoXml, entrada.xml, 'utf8');
    if (entrada.pdf !== undefined) {
      arquivoPdf = join(destino, `${base}.pdf`);
      writeFileSync(arquivoPdf, entrada.pdf);
    }
  }

  estado.notas[chave] = {
    ambiente: n.ambiente,
    competencia: n.competencia,
    modeloId: entrada.modeloId,
    cliente: n.tomaNome,
    valor: n.valor,
    serie: '',
    nDPS: 0,
    idDps: '',
    situacao: 'gerada',
    chave: n.chave,
    nNFSe: n.nNFSe,
    arquivoXml,
    ...(arquivoPdf !== undefined ? { arquivoPdf } : {}),
    origem: 'portal',
    atualizadoEm: new Date().toISOString(),
  };
  salvarEnvios(pasta, estado);
  return { nNFSe: n.nNFSe, chave: n.chave, arquivoXml, ...(arquivoPdf !== undefined ? { arquivoPdf } : {}), avisos };
}




