import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { verificarAssinatura } from '../assinatura/assinar.js';
import {
  baseApi,
  baseDanfse,
  idParaConsulta,
  interpretarEnvio,
  pedidoConsultarNfse,
  pedidoDeEnvio,
  type AmbienteApi,
  type RespostaHttp,
  type Transporte,
} from '../api/nacional.js';
import { completarComNfseXml, dadosDePrevia, gerarPdfDanfse, nomeBaseDoArquivo, prefixoDoArquivo } from '../danfse.js';
import { fichaCobranca, fichaEmissorNacional, previaDaNota, type PreviaNota } from '../fichas.js';
import { carregarModelos, gerarNota, modeloSchema, type Modelo } from '../modelos.js';
import { pastaEstadoPerfil, perfilPadrao, type Perfil } from '../perfis.js';
import { dhEmiBrasilia, montarDps } from '../xml/dps-nacional.js';
import { validarDpsXsd } from '../xml/validar-xsd.js';
import { documentoValido, soDigitos } from '../validacao.js';
import { chaveNota, lerEnvios, proximoNDps, proximoNumeroDoPortal, reservarNDps, salvarEnvios } from './estado.js';
import type { Assinador } from './transporte.js';

/**
 * Orquestra o mes de UM perfil: PREPARAR (gerar, validar, assinar) e EMITIR (enviar ao Sistema
 * Nacional). Perfis com emissao pelo portal (gov.br) so PREPARAM: geram a ficha e os dados do
 * boleto, e a pessoa registra depois o numero da nota que emitiu no portal.
 *
 * Travas contra emissao indevida:
 *  1. ambiente "treino" e o padrao; producao so quando escolhida de proposito no seletor;
 *  2. uma nota por ambiente + competencia + cliente: o que ja foi gerada nao reenvia, e um
 *     envio sem confirmacao (rede) bloqueia novo envio ate ser verificado no Sistema Nacional;
 *  3. nada e reenviado automaticamente, e cada nDPS e reservado e gravado antes de usar.
 */

const MESES_PASTA = [
  'JANEIRO', 'FEVEREIRO', 'MARCO', 'ABRIL', 'MAIO', 'JUNHO',
  'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO',
];
const VALIDADE_LOTE_MS = 2 * 3600 * 1000;

export interface Dependencias {
  assinar: Assinador;
  transporte: Transporte;
  /** certificado publico em PEM, para conferir cada assinatura; ausente no modo simulado */
  certificadoPem?: string;
}

export interface EntradaManual {
  cpfCnpj: string;
  razaoSocial: string;
  email?: string;
  valor: number;
  descricao: string;
  endereco?: {
    endereco: string;
    numero: string;
    bairro: string;
    codigoMunicipio: number;
    uf: string;
    cep: string;
  };
}

export interface ParametrosLote {
  ambiente: AmbienteApi;
  ano: number;
  mes: number;
  emissao?: string;
  itens: Array<{ modeloId: string; valor?: number }>;
  manual?: EntradaManual;
}

export type SituacaoItem = 'pronta' | 'ja-emitida' | 'bloqueada' | 'invalida';

export interface ItemLote {
  modeloId: string;
  razaoSocial: string;
  cnpj: string;
  valor: number;
  situacao: SituacaoItem;
  motivo?: string;
  nDPS?: number;
  idDps?: string;
  arquivoDps?: string;
  arquivoAssinado?: string;
  xsdValido?: boolean;
  assinaturaConfere?: boolean;
  vencimento?: string;
  ficha?: string;
  boleto?: string;
  /** dados para o visualizador da nota na tela */
  previa?: PreviaNota;
  /** perfis gov.br: numero que o portal deve dar a esta nota (sequencia das ja registradas) */
  numeroSugerido?: number;
  /** nota ja emitida: foi pelo app (api) ou so anotada a partir do portal (portal)? */
  origem?: 'api' | 'portal';
}

export interface Lote {
  id: string;
  perfilId: string;
  metodo: 'certificado' | 'govbr';
  ambiente: AmbienteApi;
  competencia: string;
  emissao: string;
  criadoEm: string;
  /** preenchido quando alguem mandou emitir este lote: depois disso ele nao pode mais ser descartado */
  emitidoEm?: string;
  itens: ItemLote[];
}

export interface ResultadoItem {
  modeloId: string;
  razaoSocial: string;
  situacao: 'gerada' | 'rejeitada' | 'incerta' | 'ignorada';
  arquivoPdf?: string;
  avisoPdf?: string;
  pdfOficial?: boolean;
  chave?: string;
  nNFSe?: string;
  erros?: string[];
  arquivoXml?: string;
  motivo?: string;
}

const pastaEstado = (perfil: Perfil): string => pastaEstadoPerfil(perfil.id);
const pastaLotes = (perfil: Perfil): string => join(pastaEstado(perfil), 'lotes');

/** Servico padrao do perfil como "molde" para clientes novos e notas avulsas. */
export function moldeDeModelo(perfil: Perfil): Omit<Modelo, 'id' | 'descricao' | 'tomador'> {
  const s = perfil.servico;
  return {
    ativo: true,
    servico: {
      atividade: s.atividade,
      itemListaServico: s.itemListaServico,
      aliquota: s.aliquota,
      issRetido: false,
      responsavelRetencao: 1,
      codigoMunicipio: perfil.empresa.codigoMunicipio,
      unidade: 'UN',
      quantidade: 1,
      valorUnitario: 1,
      discriminacao: s.descricao,
    },
    nacional: {
      nbs: s.nbs,
      codigoIndicadorOperacao: s.codigoIndicadorOperacao,
      classificacaoTributaria: s.classificacaoTributaria,
      cst: s.cst,
    },
    ...(s.cargaTributaria !== undefined ? { cargaTributaria: s.cargaTributaria } : {}),
    cobranca: { diasParaVencer: perfil.diasParaVencer },
  };
}

function modeloManual(perfil: Perfil, m: EntradaManual): Modelo {
  const doc = soDigitos(m.cpfCnpj);
  if (!documentoValido(doc)) throw new Error('CPF/CNPJ invalido (confira os digitos)');
  if (m.razaoSocial.trim() === '') throw new Error('informe o nome ou a razao social');
  if (!(m.valor > 0)) throw new Error('o valor precisa ser maior que zero');
  if (m.descricao.trim() === '') throw new Error('informe a descricao do servico');

  const molde = moldeDeModelo(perfil);
  return modeloSchema.parse({
    ...molde,
    id: `avulsa-${Date.now()}`,
    descricao: `Nota avulsa - ${m.razaoSocial.trim()}`,
    tomador: {
      cpfCnpj: doc,
      razaoSocial: m.razaoSocial.trim(),
      ...(m.endereco !== undefined ? { endereco: m.endereco } : {}),
      ...(m.email !== undefined && m.email.trim() !== '' ? { contato: { email: m.email.trim() } } : {}),
    },
    servico: { ...molde.servico, valorUnitario: m.valor, discriminacao: m.descricao.trim(), issRetido: false },
  });
}

/** Nome-base livre: se ja existir arquivo igual na pasta, acrescenta _2, _3... (nunca sobrescreve). */
export function nomeUnico(pasta: string, base: string): string {
  let nome = base;
  for (let i = 2; existsSync(join(pasta, `${nome}.pdf`)) || existsSync(join(pasta, `${nome}.xml`)); i += 1) nome = `${base}_${i}`;
  return nome;
}

export function pastaDestino(perfil: Perfil, ambiente: AmbienteApi, competencia: string): string {
  const partes = competencia.split('-');
  const ano = partes[0] ?? '';
  const mes = Number(partes[1]);
  const raiz = perfil.pastaNotas ?? (perfil.id === perfilPadrao() ? config.PASTA_NOTAS : undefined);
  if (ambiente === 'producao' && raiz !== undefined && raiz !== '') {
    return join(raiz, ano, `${MESES_PASTA[mes - 1] ?? 'MES'}-${ano.slice(2)}`);
  }
  return join('saida', 'envios', perfil.id, ambiente, competencia);
}

export function lerLote(perfil: Perfil, id: string): Lote {
  const caminho = join(pastaLotes(perfil), `${soDigitos(id)}.json`);
  if (!existsSync(caminho)) throw new Error('lote nao encontrado: gere as notas de novo');
  return JSON.parse(readFileSync(caminho, 'utf8')) as Lote;
}

function gravarLote(perfil: Perfil, lote: Lote): void {
  mkdirSync(pastaLotes(perfil), { recursive: true });
  writeFileSync(join(pastaLotes(perfil), `${lote.id}.json`), JSON.stringify(lote, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// PREPARAR
// ---------------------------------------------------------------------------

export async function prepararLote(perfil: Perfil, p: ParametrosLote, deps: Dependencias): Promise<Lote> {
  if (!Number.isInteger(p.mes) || p.mes < 1 || p.mes > 12) throw new Error('mes invalido');
  if (!Number.isInteger(p.ano) || p.ano < 2026 || p.ano > 2100) throw new Error('ano invalido');

  const porPortal = perfil.emissao.metodo === 'govbr';
  if (!porPortal && perfil.empresa.regime === 'mei') {
    throw new Error('MEI com certificado: o DPS de MEI ainda nao foi verificado contra uma nota real. Use a emissao pelo portal (gov.br).');
  }

  const competencia = `${p.ano}-${String(p.mes).padStart(2, '0')}`;
  const emissao = p.emissao ?? new Date().toLocaleDateString('sv-SE');
  const modelos = carregarModelos(perfil.id);
  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  const tpAmb = p.ambiente === 'producao' ? 1 : 2;
  const id = String(Date.now());
  const pastaLote = join('saida', 'envios', perfil.id, p.ambiente, competencia, `lote-${id}`);
  if (!porPortal) mkdirSync(pastaLote, { recursive: true });

  const escolhidos: Array<{ modelo: Modelo; valor?: number }> = [];
  for (const item of p.itens) {
    const modelo = modelos.find((m) => m.id === item.modeloId);
    if (modelo === undefined) throw new Error(`cliente desconhecido: ${item.modeloId}`);
    escolhidos.push({ modelo, ...(item.valor !== undefined ? { valor: item.valor } : {}) });
  }
  if (p.manual !== undefined) escolhidos.push({ modelo: modeloManual(perfil, p.manual), valor: p.manual.valor });
  if (escolhidos.length === 0) throw new Error('selecione ao menos um cliente');

  const itens: ItemLote[] = [];
  // Numeros PROVISORIOS: sao os proximos da fila, mas so sao consumidos no EMITIR. Assim gerar de
  // novo ou descartar nunca deixa buraco na numeracao.
  const baseNDps = proximoNDps(estado, p.ambiente, config.DPS_SERIE);
  let numerados = 0;
  let sugeridos = 0;
  for (const { modelo, valor } of escolhidos) {
    const base: ItemLote = {
      modeloId: modelo.id,
      razaoSocial: modelo.tomador.razaoSocial,
      cnpj: modelo.tomador.cpfCnpj,
      valor: valor ?? Math.round(modelo.servico.quantidade * modelo.servico.valorUnitario * 100) / 100,
      situacao: 'invalida',
    };

    const registro = estado.notas[chaveNota(p.ambiente, competencia, modelo.id)];
    if (registro?.situacao === 'gerada') {
      itens.push({ ...base, situacao: 'ja-emitida', ...(registro.origem !== undefined ? { origem: registro.origem } : {}), motivo: `Ja emitida neste mes${registro.nNFSe !== undefined ? ` (NFS-e ${registro.nNFSe})` : ''}.` });
      continue;
    }
    if (registro?.situacao === 'enviando' || registro?.situacao === 'incerta') {
      itens.push({ ...base, situacao: 'bloqueada', motivo: 'Um envio anterior ficou sem confirmacao. Use "Verificar envios incertos" antes de gerar de novo.' });
      continue;
    }

    try {
      const ajustado: Modelo =
        valor === undefined ? modelo : { ...modelo, servico: { ...modelo.servico, quantidade: 1, valorUnitario: valor } };

      if (porPortal) {
        // sem DPS, sem assinatura: so a ficha e os dados do boleto
        const gerada = gerarNota(ajustado, competencia, 1, emissao); // RPS de enchimento: nao ha DPS neste modo
        itens.push({
          ...base,
          valor: gerada.valorServicos,
          situacao: 'pronta',
          vencimento: gerada.vencimento,
          ficha: fichaEmissorNacional(gerada, perfil.empresa.regime),
          previa: previaDaNota(gerada, perfil.empresa),
          boleto: fichaCobranca(gerada),
          numeroSugerido: proximoNumeroDoPortal(estado) + sugeridos++,
        });
        continue;
      }

      const nDPS = baseNDps + numerados;
      const gerada = gerarNota(ajustado, competencia, nDPS, emissao);
      const { xml, id: idDps } = montarDps(gerada.nota, {
        tpAmb,
        dhEmi: dhEmiBrasilia(),
        verAplic: 'emissor-ia-0.1.0',
        serie: config.DPS_SERIE,
        nDPS,
        prestador: {
          cnpj: perfil.empresa.cnpj,
          codigoMunicipio: perfil.empresa.codigoMunicipio,
          fone: perfil.empresa.fone?.replace(/[^0-9]/g, '') || undefined,
          email: perfil.empresa.email || undefined,
        },
      });
      const xsd = await validarDpsXsd(xml);
      if (xsd.valido) numerados += 1;
      const arquivoDps = join(pastaLote, `dps-${modelo.id}.xml`);
      writeFileSync(arquivoDps, xml, 'utf8');
      itens.push({
        ...base,
        valor: gerada.valorServicos,
        situacao: xsd.valido ? 'pronta' : 'invalida',
        ...(xsd.valido ? {} : { motivo: `DPS fora do esquema oficial: ${xsd.erros.slice(0, 2).join('; ')}` }),
        nDPS,
        idDps,
        arquivoDps,
        xsdValido: xsd.valido,
        vencimento: gerada.vencimento,
        ficha: fichaEmissorNacional(gerada, perfil.empresa.regime),
        previa: previaDaNota(gerada, perfil.empresa),
        boleto: fichaCobranca(gerada),
      });
    } catch (erro) {
      itens.push({ ...base, situacao: 'invalida', motivo: (erro as Error).message });
    }
  }

  // NAO assina aqui: preparar so monta e valida (sem PIN). A assinatura acontece no EMITIR, no mesmo
  // passo do envio, para o PIN ser pedido uma unica vez, depois que o usuario conferiu as notas.

  const lote: Lote = {
    id, perfilId: perfil.id, metodo: perfil.emissao.metodo, ambiente: p.ambiente, competencia, emissao,
    criadoEm: new Date().toISOString(), itens,
  };
  gravarLote(perfil, lote);
  return lote;
}

// ---------------------------------------------------------------------------
// EMITIR (pelo app, com certificado)
// ---------------------------------------------------------------------------

export async function emitirLote(perfil: Perfil, loteId: string, deps: Dependencias): Promise<ResultadoItem[]> {
  if (perfil.emissao.metodo !== 'certificado') {
    throw new Error('Este perfil emite pelo portal (gov.br): use a ficha e depois registre o numero da nota.');
  }
  const lote = lerLote(perfil, loteId);
  if (Date.now() - new Date(lote.criadoEm).getTime() > VALIDADE_LOTE_MS) {
    throw new Error('Este lote tem mais de 2 horas. Gere as notas de novo (a data/hora da emissao fica no DPS).');
  }

  if (lote.emitidoEm !== undefined) throw new Error('Este lote ja foi enviado. Gere as notas de novo se precisar.');

  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  const resultados: ResultadoItem[] = [];
  const enviar: ItemLote[] = [];

  // A numeracao dos DPS e sequencial e nao pode ter buraco nem repeticao. Confere que os numeros
  // gerados continuam sendo os proximos da fila (se outra emissao passou na frente, gerar de novo).
  {
    let esperado = proximoNDps(estado, lote.ambiente, config.DPS_SERIE);
    for (const item of lote.itens) {
      if (item.situacao !== 'pronta' || item.nDPS === undefined) continue;
      const anterior = estado.notas[chaveNota(lote.ambiente, lote.competencia, item.modeloId)];
      if (anterior !== undefined && anterior.situacao !== 'rejeitada') continue; // sera ignorada (ja emitida)
      if (item.nDPS !== esperado) {
        throw new Error('A numeracao das notas mudou desde que elas foram geradas (houve outra emissao). Gere as notas de novo; nada foi enviado.');
      }
      esperado += 1;
    }
  }

  for (const item of lote.itens) {
    const pronto = item.situacao === 'pronta' && item.arquivoDps !== undefined && item.idDps !== undefined && item.nDPS !== undefined;
    if (!pronto) {
      resultados.push({ modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'ignorada', motivo: item.motivo ?? 'nao esta pronta' });
      continue;
    }
    const chave = chaveNota(lote.ambiente, lote.competencia, item.modeloId);
    const anterior = estado.notas[chave];
    if (anterior !== undefined && anterior.situacao !== 'rejeitada') {
      resultados.push({ modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'ignorada', motivo: `ja consta como "${anterior.situacao}" neste mes` });
      continue;
    }
    // trava 2: consome o numero e grava ANTES de falar com a rede
    if (reservarNDps(pasta, estado, lote.ambiente, config.DPS_SERIE) !== item.nDPS) throw new Error('numeracao inconsistente: nada foi enviado');
    estado.notas[chave] = {
      ambiente: lote.ambiente,
      competencia: lote.competencia,
      modeloId: item.modeloId,
      cliente: item.razaoSocial,
      valor: item.valor,
      serie: config.DPS_SERIE,
      nDPS: item.nDPS as number,
      idDps: item.idDps as string,
      situacao: 'enviando',
      origem: 'api',
      atualizadoEm: new Date().toISOString(),
    };
    salvarEnvios(pasta, estado);
    enviar.push(item);
  }

  if (enviar.length === 0) return resultados;

  // a partir daqui o lote conta como emitido (nao pode mais ser descartado nem reenviado)
  lote.emitidoEm = new Date().toISOString();
  gravarLote(perfil, lote);

  // o processo de envio assina cada DPS e envia, com UMA abertura da chave (um unico PIN)
  const destino = pastaDestino(perfil, lote.ambiente, lote.competencia);
  mkdirSync(destino, { recursive: true });
  const bases = new Map<string, string>();
  for (const i of enviar) {
    const b = nomeUnico(destino, nomeBaseDoArquivo(prefixoDoArquivo(perfil.empresa.razaoSocial), i.razaoSocial, lote.competencia));
    bases.set(i.modeloId, b);
  }
  const pedidos = enviar.map((i) => ({
    id: i.modeloId,
    metodo: 'POST' as const,
    url: `${baseApi(lote.ambiente)}/nfse`,
    dpsEntrada: i.arquivoDps as string,
    dpsSaida: (i.arquivoDps as string).replace('.xml', '-assinado.xml'),
    algoritmo: config.ASSINATURA_DPS,
    ...(baseDanfse(lote.ambiente) !== '' ? { danfseBase: baseDanfse(lote.ambiente), danfseSaida: join(destino, `${bases.get(i.modeloId) as string}.pdf`) } : {}),
  }));
  let respostas;
  try {
    respostas = await deps.transporte(pedidos);
  } catch (erro) {
    respostas = pedidos.map((p) => ({ id: p.id, erroRede: (erro as Error).message, ambiguo: true }));
  }

  for (const item of enviar) {
    const chave = chaveNota(lote.ambiente, lote.competencia, item.modeloId);
    const registro = estado.notas[chave];
    if (registro === undefined) continue;
    const resposta: RespostaHttp = respostas.find((r) => r.id === item.modeloId) ?? { id: item.modeloId, erroRede: 'sem resposta', ambiguo: true };
    if (resposta.erroAssinatura !== undefined) {
      // nada foi enviado: libera o item para tentar de novo
      delete estado.notas[chave];
      salvarEnvios(pasta, estado);
      resultados.push({ modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'ignorada', motivo: `Nao foi possivel assinar: ${resposta.erroAssinatura}. Nada foi enviado; pode tentar de novo.` });
      continue;
    }
    const desfecho = interpretarEnvio(resposta);
    registro.atualizadoEm = new Date().toISOString();

    if (desfecho.tipo === 'gerada') {
      registro.situacao = 'gerada';
      registro.chave = desfecho.chave;
      if (desfecho.nNFSe !== undefined) registro.nNFSe = desfecho.nNFSe;
      // arquivos: 2RL-TOMADOR_MM_AAAA.xml e .pdf (sem sobrescrever outro do mesmo nome)
      const base = bases.get(item.modeloId) as string;
      let arquivoXml: string | undefined;
      if (desfecho.nfseXml !== undefined) {
        arquivoXml = join(destino, `${base}.xml`);
        writeFileSync(arquivoXml, desfecho.nfseXml, 'utf8');
        registro.arquivoXml = arquivoXml;
      }
      let arquivoPdf: string | undefined;
      let avisoPdf: string | undefined;
      const pdfOficial = resposta.danfse === 'ok' && existsSync(join(destino, `${base}.pdf`));
      if (pdfOficial) {
        arquivoPdf = join(destino, `${base}.pdf`);
        registro.arquivoPdf = arquivoPdf;
      } else if (item.previa !== undefined) {
        try {
          let dados = dadosDePrevia(item.previa, lote.ambiente);
          if (desfecho.nfseXml !== undefined) dados = completarComNfseXml(dados, desfecho.nfseXml);
          else dados = { ...dados, emitida: true, ...(desfecho.nNFSe !== undefined ? { nNFSe: desfecho.nNFSe } : {}), chave: desfecho.chave };
          arquivoPdf = join(destino, `${base}.pdf`);
          await gerarPdfDanfse(dados, arquivoPdf);
          registro.arquivoPdf = arquivoPdf;
        } catch (erro) {
          arquivoPdf = undefined;
          avisoPdf = `PDF nao gerado: ${(erro as Error).message}`;
        }
      }
      if (!pdfOficial && arquivoPdf !== undefined) avisoPdf = `PDF oficial indisponivel agora (${resposta.danfse ?? 'sem tentativa'}): salvei o PDF do ContMia. Baixe o oficial no portal nfse.gov.br se precisar.`;
      resultados.push({
        modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'gerada', chave: desfecho.chave,
        ...(desfecho.nNFSe !== undefined ? { nNFSe: desfecho.nNFSe } : {}),
        ...(arquivoXml !== undefined ? { arquivoXml } : {}),
        ...(arquivoPdf !== undefined ? { arquivoPdf } : {}),
        ...(avisoPdf !== undefined ? { avisoPdf } : {}),
        pdfOficial,
      });
    } else if (desfecho.tipo === 'rejeitada') {
      registro.situacao = 'rejeitada';
      registro.erros = desfecho.erros;
      resultados.push({ modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'rejeitada', erros: desfecho.erros });
    } else {
      registro.situacao = 'incerta';
      registro.erros = [desfecho.motivo];
      resultados.push({ modeloId: item.modeloId, razaoSocial: item.razaoSocial, situacao: 'incerta', motivo: desfecho.motivo });
    }
    salvarEnvios(pasta, estado);
  }
  return resultados;
}

// ---------------------------------------------------------------------------
// REGISTRAR NOTA EMITIDA NO PORTAL (perfis gov.br)
// ---------------------------------------------------------------------------

/** A pessoa emitiu no portal e informa o numero: o app passa a tratar o mes como "ja emitido". */
/**
 * Descarta um lote GERADO e nao emitido: apaga o lote e os arquivos. Nao consome numero algum
 * (os numeros so sao reservados no EMITIR), entao a numeracao continua sem buracos.
 */
export function descartarLote(perfil: Perfil, loteId: string): void {
  const lote = lerLote(perfil, loteId);
  if (lote.emitidoEm !== undefined) throw new Error('Este lote ja foi enviado: nao da para descartar. Use "Verificar envios incertos" ou consulte as notas emitidas.');
  const pastaLote = join('saida', 'envios', perfil.id, lote.ambiente, lote.competencia, `lote-${soDigitos(lote.id)}`);
  rmSync(pastaLote, { recursive: true, force: true });
  rmSync(join(pastaLotes(perfil), `${soDigitos(lote.id)}.json`), { force: true });
}

/**
 * Apaga TUDO do ambiente de TREINO deste perfil: registros de notas, numeracao, lotes e arquivos.
 * Producao nunca e tocada (por construcao: so remove entradas com ambiente 'treino').
 */
export function limparTreino(perfil: Perfil): { notas: number } {
  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  let notas = 0;
  for (const [chave, n] of Object.entries(estado.notas)) {
    if (n.ambiente === 'treino') {
      delete estado.notas[chave];
      notas += 1;
    }
  }
  for (const chave of Object.keys(estado.proximoDps)) if (chave.startsWith('treino:')) delete estado.proximoDps[chave];
  salvarEnvios(pasta, estado);
  const dirLotes = pastaLotes(perfil);
  if (existsSync(dirLotes)) {
    for (const arq of readdirSync(dirLotes)) {
      if (!arq.endsWith('.json')) continue;
      const lote = JSON.parse(readFileSync(join(dirLotes, arq), 'utf8')) as { ambiente?: string };
      if (lote.ambiente === 'treino') rmSync(join(dirLotes, arq), { force: true });
    }
  }
  rmSync(join('saida', 'envios', perfil.id, 'treino'), { recursive: true, force: true });
  rmSync(join('saida', 'envios', perfil.id, 'previas'), { recursive: true, force: true });
  return { notas };
}

/**
 * Desfaz um registro "emitida no portal" feito por engano (o app so anotou o numero; nada foi emitido por ele).
 * Notas emitidas PELO APP (origem 'api') nunca podem ser desfeitas.
 */
export function desfazerRegistroDoPortal(perfil: Perfil, ambiente: AmbienteApi, competencia: string, modeloId: string): void {
  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  const chave = chaveNota(ambiente, competencia, modeloId);
  const n = estado.notas[chave];
  if (n === undefined) throw new Error('nao ha registro desta nota');
  if (n.origem !== 'portal' || n.situacao !== 'gerada') throw new Error('so da para desfazer um registro anotado do portal (notas emitidas pelo app nao se desfazem)');
  delete estado.notas[chave];
  salvarEnvios(pasta, estado);
}

export function registrarEmitidaNoPortal(
  perfil: Perfil,
  loteId: string,
  modeloId: string,
  nNFSe: string,
): void {
  const lote = lerLote(perfil, loteId);
  const item = lote.itens.find((i) => i.modeloId === modeloId);
  if (item === undefined) throw new Error('cliente nao encontrado neste lote');
  if (item.situacao === 'ja-emitida') throw new Error('esta nota ja esta registrada como emitida');
  const numero = nNFSe.trim();
  if (numero === '' || numero.length > 15) throw new Error('informe o numero da NFS-e');

  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  const chave = chaveNota(lote.ambiente, lote.competencia, modeloId);
  if (estado.notas[chave]?.situacao === 'gerada') throw new Error('esta nota ja esta registrada como emitida');
  estado.notas[chave] = {
    ambiente: lote.ambiente,
    competencia: lote.competencia,
    modeloId,
    cliente: item.razaoSocial,
    valor: item.valor,
    serie: '',
    nDPS: 0,
    idDps: '',
    situacao: 'gerada',
    nNFSe: numero,
    origem: 'portal',
    atualizadoEm: new Date().toISOString(),
  };
  salvarEnvios(pasta, estado);
}

// ---------------------------------------------------------------------------
// VERIFICAR ENVIOS INCERTOS
// ---------------------------------------------------------------------------

/**
 * Para cada nota "enviando"/"incerta": pergunta ao Sistema Nacional se o DPS gerou NFS-e
 * (GET /dps/{id}). Achou: registra como gerada e baixa o XML. Nao achou (404): marca como
 * rejeitada, e so entao libera um novo envio.
 */
export async function verificarIncertas(perfil: Perfil, ambiente: AmbienteApi, transporte: Transporte): Promise<ResultadoItem[]> {
  const pasta = pastaEstado(perfil);
  const estado = lerEnvios(pasta);
  const pendentes = Object.entries(estado.notas).filter(
    ([, n]) => n.ambiente === ambiente && (n.situacao === 'incerta' || n.situacao === 'enviando'),
  );
  if (pendentes.length === 0) return [];

  const respostas = await transporte(
    pendentes.map(([chave, n]) => ({ id: chave, metodo: 'GET' as const, url: `${baseApi(ambiente)}/dps/${idParaConsulta(n.idDps)}` })),
  );

  const resultados: ResultadoItem[] = [];
  const consultas: Array<{ chaveEstado: string; chaveAcesso: string }> = [];
  for (const [chaveEstado, nota] of pendentes) {
    const r = respostas.find((x) => x.id === chaveEstado);
    const base = { modeloId: nota.modeloId, razaoSocial: nota.cliente ?? nota.modeloId };
    if (r?.erroRede !== undefined || r?.status === undefined) {
      resultados.push({ ...base, situacao: 'incerta', motivo: r?.erroRede ?? 'sem resposta' });
      continue;
    }
    if (r.status === 404) {
      nota.situacao = 'rejeitada';
      nota.erros = ['O Sistema Nacional nao tem NFS-e para este DPS: pode emitir de novo.'];
      nota.atualizadoEm = new Date().toISOString();
      resultados.push({ ...base, situacao: 'rejeitada', erros: nota.erros });
      continue;
    }
    let chaveAcesso: string | undefined;
    try {
      const j = JSON.parse(r.corpo ?? '{}') as { chaveAcesso?: string };
      chaveAcesso = j.chaveAcesso;
    } catch {
      chaveAcesso = undefined;
    }
    if (r.status >= 200 && r.status < 300 && chaveAcesso !== undefined) {
      nota.situacao = 'gerada';
      nota.chave = chaveAcesso;
      nota.atualizadoEm = new Date().toISOString();
      consultas.push({ chaveEstado, chaveAcesso });
      resultados.push({ ...base, situacao: 'gerada', chave: chaveAcesso });
    } else {
      resultados.push({ ...base, situacao: 'incerta', motivo: `resposta inesperada (HTTP ${r.status})` });
    }
  }

  if (consultas.length > 0) {
    const baixadas = await transporte(consultas.map((c) => pedidoConsultarNfse(c.chaveEstado, ambiente, c.chaveAcesso)));
    for (const c of consultas) {
      const r = baixadas.find((x) => x.id === c.chaveEstado);
      const nota = estado.notas[c.chaveEstado];
      if (r?.corpo === undefined || nota === undefined) continue;
      try {
        const j = JSON.parse(r.corpo) as { nfseXmlGZipB64?: string };
        if (j.nfseXmlGZipB64 !== undefined) {
          const { decodificarXml } = await import('../api/nacional.js');
          const destino = pastaDestino(perfil, ambiente, nota.competencia);
          mkdirSync(destino, { recursive: true });
          const arquivo = join(destino, `${nota.modeloId.toUpperCase()}-NFSe_${c.chaveAcesso}.xml`);
          writeFileSync(arquivo, decodificarXml(j.nfseXmlGZipB64), 'utf8');
          nota.arquivoXml = arquivo;
        }
      } catch {
        /* o XML pode ser baixado depois; a chave ja esta registrada */
      }
    }
  }
  salvarEnvios(pasta, estado);
  return resultados;
}
