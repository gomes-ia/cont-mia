import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import type { PreviaNota } from './fichas.js';

/**
 * Documento auxiliar da NFS-e (DANFSe) gerado pelo proprio app, no padrao visual do Emissor Nacional,
 * e convertido em PDF pelo Chrome/Edge instalado (sem dependencia nova). Depois da emissao os dados
 * vem do XML da NFS-e devolvido pelo Sistema Nacional; antes, da previa (com marca "PREVIA").
 * Nao e o arquivo oficial do governo: o oficial continua sendo o do portal nfse.gov.br.
 */

export interface DadosDanfse {
  emitida: boolean;
  ambiente: 'producao' | 'treino';
  nNFSe?: string;
  chave?: string;
  dhProc?: string;
  competencia: string;
  emissao: string;
  emit: { cnpj: string; nome: string; fantasia?: string; fone?: string; email?: string; endereco?: string; municipio: string; regime: string };
  toma: { doc: string; tipoDoc: string; nome: string; endereco?: string; email?: string };
  serv: { codTrib: string; descTrib?: string; nbs?: string; descNbs?: string; local: string; descricao: string };
  valores: { servico: number; liquido: number; issRetido: boolean; aprox?: { federal: number; estadual: number; municipal: number } };
  ibscbs?: { indOp?: string; cst?: string; classTrib?: string; baseCalculo?: number; aliqIbsUf?: string; aliqCbs?: string; ibs?: number; cbs?: number };
  vencimento?: string;
}

export function dadosDePrevia(p: PreviaNota, ambiente: 'producao' | 'treino'): DadosDanfse {
  return {
    emitida: false,
    ambiente,
    competencia: p.competencia,
    emissao: p.emissao,
    emit: {
      cnpj: p.prestador.cnpj,
      nome: p.prestador.razaoSocial,
      ...(p.prestador.fantasia !== undefined ? { fantasia: p.prestador.fantasia } : {}),
      ...(p.prestador.fone !== undefined ? { fone: p.prestador.fone } : {}),
      ...(p.prestador.email !== undefined ? { email: p.prestador.email } : {}),
      municipio: p.prestador.municipio,
      regime: p.prestador.regime,
    },
    toma: { doc: p.tomador.doc, tipoDoc: p.tomador.tipoDoc, nome: p.tomador.nome, ...(p.tomador.endereco !== undefined ? { endereco: p.tomador.endereco } : {}), ...(p.tomador.email !== undefined ? { email: p.tomador.email } : {}) },
    serv: { codTrib: p.servico.codigoTributacao, ...(p.servico.nbs !== undefined ? { nbs: p.servico.nbs } : {}), local: p.servico.local, descricao: p.servico.descricao },
    valores: { servico: p.valores.servico, liquido: p.valores.liquido, issRetido: p.valores.issRetido, ...(p.valores.aprox !== undefined ? { aprox: p.valores.aprox } : {}) },
    ...(p.ibscbs !== undefined ? { ibscbs: { ...(p.ibscbs.indicadorOperacao !== undefined ? { indOp: p.ibscbs.indicadorOperacao } : {}), ...(p.ibscbs.cst !== undefined ? { cst: p.ibscbs.cst } : {}), ...(p.ibscbs.classificacao !== undefined ? { classTrib: p.ibscbs.classificacao } : {}) } } : {}),
    vencimento: p.vencimento,
  };
}

type No = Record<string, unknown>;
const txt = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
const num = (v: unknown): number | undefined => {
  const t = txt(v);
  if (t === undefined) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const sub = (o: unknown, k: string): No => ((o as No | undefined)?.[k] ?? {}) as No;

/** Completa os dados da previa com o que o Sistema Nacional devolveu no XML da NFS-e (autoritativo). */
export function completarComNfseXml(base: DadosDanfse, nfseXml: string): DadosDanfse {
  const raiz = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false }).parse(nfseXml) as No;
  const inf = sub(sub(raiz, 'NFSe'), 'infNFSe');
  const dados: DadosDanfse = { ...base, emitida: true };
  const id = txt(inf['@_Id']);
  if (id !== undefined) dados.chave = id.replace(/^NFS/, '');
  const n = txt(inf.nNFSe);
  if (n !== undefined) dados.nNFSe = n;
  const proc = txt(inf.dhProc);
  if (proc !== undefined) dados.dhProc = proc;
  const xTrib = txt(inf.xTribNac);
  const xNbs = txt(inf.xNBS);
  if (xTrib !== undefined) dados.serv = { ...dados.serv, descTrib: xTrib };
  if (xNbs !== undefined) dados.serv = { ...dados.serv, descNbs: xNbs };

  const emit = sub(inf, 'emit');
  const e = sub(emit, 'enderNac');
  if (txt(e.xLgr) !== undefined) {
    const cep = txt(e.CEP);
    dados.emit = {
      ...dados.emit,
      endereco: `${txt(e.xLgr)}, ${txt(e.nro) ?? 's/n'} - ${txt(e.xBairro) ?? ''} - ${txt(e.UF) ?? ''}${cep !== undefined ? ` - CEP ${cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : ''}`,
      ...(txt(emit.fone) !== undefined ? { fone: txt(emit.fone) as string } : {}),
    };
  }
  const vLiq = num(sub(inf, 'valores').vLiq);
  if (vLiq !== undefined) dados.valores = { ...dados.valores, liquido: vLiq };

  const trib = sub(sub(sub(sub(sub(inf, 'DPS'), 'infDPS'), 'valores'), 'trib'), 'totTrib');
  const tt = sub(trib, 'vTotTrib');
  if (num(tt.vTotTribFed) !== undefined) {
    dados.valores = { ...dados.valores, aprox: { federal: num(tt.vTotTribFed) ?? 0, estadual: num(tt.vTotTribEst) ?? 0, municipal: num(tt.vTotTribMun) ?? 0 } };
  }

  const ib = sub(inf, 'IBSCBS');
  const iv = sub(ib, 'valores');
  const tot = sub(ib, 'totCIBS');
  if (Object.keys(ib).length > 0) {
    dados.ibscbs = {
      ...dados.ibscbs,
      ...(num(iv.vBC) !== undefined ? { baseCalculo: num(iv.vBC) as number } : {}),
      ...(txt(sub(iv, 'uf').pAliqEfetUF) !== undefined ? { aliqIbsUf: txt(sub(iv, 'uf').pAliqEfetUF) as string } : {}),
      ...(txt(sub(iv, 'fed').pAliqEfetCBS) !== undefined ? { aliqCbs: txt(sub(iv, 'fed').pAliqEfetCBS) as string } : {}),
      ...(num(sub(tot, 'gIBS').vIBSTot) !== undefined ? { ibs: num(sub(tot, 'gIBS').vIBSTot) as number } : {}),
      ...(num(sub(tot, 'gCBS').vCBS) !== undefined ? { cbs: num(sub(tot, 'gCBS').vCBS) as number } : {}),
    };
  }
  return dados;
}

// ---------------------------------------------------------------------------
// HTML (A4)
// ---------------------------------------------------------------------------

const esc = (t: unknown): string => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const brl = (n: number): string => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataBr = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/');
const dataHora = (iso: string): string => `${dataBr(iso)} ${iso.slice(11, 19)}`;
const celula = (rotulo: string, valor: unknown, largura = 1): string =>
  `<div class="c" style="flex:${largura}"><span>${esc(rotulo)}</span><b>${valor === undefined || valor === '' ? '-' : esc(valor)}</b></div>`;

export function htmlDanfse(d: DadosDanfse): string {
  const previa = !d.emitida;
  const v = d.valores;
  const ib = d.ibscbs;
  const aviso = previa
    ? 'PRÉVIA - NFS-e AINDA NÃO EMITIDA. Este documento não tem valor fiscal.'
    : d.ambiente === 'treino'
      ? 'NFS-e emitida em ambiente de TREINO (produção restrita): sem valor fiscal.'
      : '';
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>NFS-e</title><style>
@page { size: A4; margin: 10mm; }
* { box-sizing: border-box; } body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt; color: #111; }
.cab { display: flex; align-items: center; gap: 14px; border: 1px solid #222; padding: 8px 10px; }
.logo { flex: none; width: 58px; height: 58px; border-radius: 12px; background: #1f6b5c; color: #fff; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 11pt; white-space: nowrap; }
.cab h1 { margin: 0; font-size: 13pt; } .cab .sub { font-size: 8.5pt; color: #444; }
.chave { margin-left: auto; text-align: right; max-width: 52%; } .chave span { display: block; font-size: 7.5pt; color: #444; } .chave b { font-size: 8.5pt; word-break: break-all; }
.aviso { margin-top: 6px; padding: 6px 10px; border: 1px solid #b58a00; background: #fff4d6; font-weight: 700; font-size: 9pt; }
.sec { margin-top: 6px; border: 1px solid #222; } .sec > h2 { margin: 0; padding: 3px 8px; background: #e6ebe9; font-size: 8.5pt; letter-spacing: .4px; border-bottom: 1px solid #222; }
.lin { display: flex; } .c { padding: 4px 8px; border-right: 1px solid #c9d0cd; border-bottom: 1px solid #c9d0cd; min-width: 0; } .lin .c:last-child { border-right: 0; }
.c span { display: block; font-size: 7pt; color: #555; text-transform: uppercase; } .c b { font-weight: 600; font-size: 9pt; word-break: break-word; }
.lin:last-child .c { border-bottom: 0; }
.tot b { font-size: 12pt; }
.marca { position: fixed; top: 38%; left: 8%; font-size: 120pt; font-weight: 800; color: rgba(150,110,0,.10); transform: rotate(-28deg); letter-spacing: 10px; z-index: 0; }
.rod { margin-top: 8px; font-size: 7.5pt; color: #444; }
</style></head><body>
${previa ? '<div class="marca">PRÉVIA</div>' : ''}
<div class="cab"><div class="logo">NFS-e</div><div><h1>DANFSe - Documento Auxiliar da NFS-e</h1><div class="sub">Nota Fiscal de Serviço eletrônica - Padrão Nacional</div></div>
<div class="chave"><span>Chave de acesso da NFS-e</span><b>${esc(d.chave ?? 'ainda não gerada')}</b></div></div>
${aviso !== '' ? `<div class="aviso">${esc(aviso)}</div>` : ''}
<div class="sec"><div class="lin">${celula('Número da NFS-e', d.nNFSe ?? '-')}${celula('Competência da NFS-e', dataBr(d.competencia))}${celula('Data e hora da emissão', d.dhProc !== undefined ? dataHora(d.dhProc) : dataBr(d.emissao))}${celula('Ambiente', d.ambiente === 'producao' ? 'Produção' : 'Treino (produção restrita)')}</div></div>
<div class="sec"><h2>EMITENTE DA NFS-e</h2>
<div class="lin">${celula('CNPJ / CPF', d.emit.cnpj)}${celula('Telefone', d.emit.fone)}${celula('E-mail', d.emit.email, 1.6)}</div>
<div class="lin">${celula('Nome / Nome empresarial', d.emit.nome, 2)}${celula('Município', d.emit.municipio)}</div>
<div class="lin">${celula('Endereço', d.emit.endereco, 3)}</div>
<div class="lin">${celula('Simples Nacional na data de competência', d.emit.regime, 2)}${celula('Regime de apuração tributária pelo SN', d.emit.regime.startsWith('Micro') ? 'Não se aplica ao MEI' : 'Tributos federais e municipal pelo SN')}</div></div>
<div class="sec"><h2>TOMADOR DO SERVIÇO</h2>
<div class="lin">${celula(d.toma.tipoDoc, d.toma.doc)}${celula('Nome / Nome empresarial', d.toma.nome, 2.2)}${celula('E-mail', d.toma.email, 1.4)}</div>
<div class="lin">${celula('Endereço', d.toma.endereco, 3)}</div></div>
<div class="sec"><h2>INTERMEDIÁRIO DO SERVIÇO</h2><div class="lin">${celula('', 'Intermediário do Serviço não identificado na NFS-e', 3)}</div></div>
<div class="sec"><h2>SERVIÇO PRESTADO</h2>
<div class="lin">${celula('Código de tributação nacional', `${d.serv.codTrib}${d.serv.descTrib !== undefined ? ' - ' + d.serv.descTrib : ''}`, 2.4)}${celula('Local da prestação', d.serv.local)}</div>
<div class="lin">${celula('Código NBS', `${d.serv.nbs ?? '-'}${d.serv.descNbs !== undefined ? ' - ' + d.serv.descNbs : ''}`, 3)}</div>
<div class="lin">${celula('Descrição do serviço', d.serv.descricao, 3)}</div></div>
<div class="sec"><h2>TRIBUTAÇÃO MUNICIPAL</h2>
<div class="lin">${celula('Tributação do ISSQN', 'Operação tributável')}${celula('Retenção do ISSQN', v.issRetido ? 'RETIDO' : 'Não retido')}${celula('Município de incidência', d.serv.local)}</div>
<div class="lin">${celula('Regime especial de tributação', 'Nenhum')}${celula('Suspensão da exigibilidade', 'Não')}${celula('Benefício municipal', 'Não')}</div></div>
<div class="sec"><h2>TRIBUTAÇÃO FEDERAL</h2><div class="lin">${celula('PIS / COFINS', '-')}${celula('IRRF / CSLL / CP', '-')}</div></div>
<div class="sec tot"><h2>VALOR TOTAL DA NFS-e</h2>
<div class="lin">${celula('Valor do serviço', 'R$ ' + brl(v.servico))}${celula('Desconto', 'R$ 0,00')}${celula('Total das retenções', v.issRetido ? 'ISSQN retido' : 'R$ 0,00')}${celula('Valor líquido da NFS-e', 'R$ ' + brl(v.liquido))}</div></div>
${ib !== undefined ? `<div class="sec"><h2>IBS / CBS</h2>
<div class="lin">${celula('Indicador da operação', ib.indOp)}${celula('CST', ib.cst)}${celula('Classificação tributária', ib.classTrib)}${celula('Base de cálculo', ib.baseCalculo !== undefined ? 'R$ ' + brl(ib.baseCalculo) : undefined)}</div>
${ib.ibs !== undefined || ib.cbs !== undefined ? `<div class="lin">${celula('IBS (UF)', ib.aliqIbsUf !== undefined ? ib.aliqIbsUf + '%' : undefined)}${celula('Valor do IBS', ib.ibs !== undefined ? 'R$ ' + brl(ib.ibs) : undefined)}${celula('CBS', ib.aliqCbs !== undefined ? ib.aliqCbs + '%' : undefined)}${celula('Valor da CBS', ib.cbs !== undefined ? 'R$ ' + brl(ib.cbs) : undefined)}</div>` : ''}</div>` : ''}
${v.aprox !== undefined ? `<div class="sec"><h2>TOTAIS APROXIMADOS DOS TRIBUTOS</h2><div class="lin">${celula('Federais', 'R$ ' + brl(v.aprox.federal))}${celula('Estaduais', 'R$ ' + brl(v.aprox.estadual))}${celula('Municipais', 'R$ ' + brl(v.aprox.municipal))}</div></div>` : ''}
${d.vencimento !== undefined ? `<div class="sec"><h2>INFORMAÇÕES COMPLEMENTARES</h2><div class="lin">${celula('Vencimento do boleto', dataBr(d.vencimento))}</div></div>` : ''}
<div class="rod">Documento gerado pelo ContMia${d.chave !== undefined ? ` · Consulta pública: https://www.nfse.gov.br/ConsultaPublica` : ''}. Não substitui o DANFSe oficial do portal nfse.gov.br.</div>
</body></html>`;
}

// ---------------------------------------------------------------------------
// PDF pelo navegador instalado
// ---------------------------------------------------------------------------

const NAVEGADORES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function acharNavegador(): string | undefined {
  const forcado = process.env.NAVEGADOR_PDF;
  if (forcado !== undefined && forcado !== '' && existsSync(forcado)) return forcado;
  return NAVEGADORES.find((c) => existsSync(c));
}

export async function gerarPdfDanfse(dados: DadosDanfse, saidaPdf: string): Promise<void> {
  const navegador = acharNavegador();
  if (navegador === undefined) throw new Error('nao achei o Chrome nem o Edge para gerar o PDF (defina NAVEGADOR_PDF)');
  mkdirSync(dirname(saidaPdf), { recursive: true });
  const html = `${saidaPdf}.tmp.html`;
  writeFileSync(html, htmlDanfse(dados), 'utf8');
  const perfilTemp = `${saidaPdf}.tmp-perfil`;
  try {
    await new Promise<void>((ok, falha) => {
      execFile(
        navegador,
        ['--headless=new', '--disable-gpu', '--no-sandbox', `--user-data-dir=${resolve(perfilTemp)}`, '--no-pdf-header-footer', `--print-to-pdf=${resolve(saidaPdf)}`, pathToFileURL(resolve(html)).href],
        { timeout: 60_000 },
        (erro) => (erro === null ? ok() : falha(erro)),
      );
    });
    if (!existsSync(saidaPdf)) throw new Error('o navegador nao gerou o PDF');
  } finally {
    rmSync(html, { force: true });
    rmSync(perfilTemp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Nome dos arquivos: 2RL-TOMADOR_MM_AAAA
// ---------------------------------------------------------------------------

const semAcento = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function prefixoDoArquivo(razaoSocial: string): string {
  const limpo = razaoSocial.replace(/^[0-9]{2}\.[0-9]{3}\.[0-9]{3} /, '');
  return semAcento(limpo).split(/\s+/)[0]?.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'NOTA';
}

export function nomeBaseDoArquivo(prefixo: string, tomador: string, competencia: string): string {
  const [ano, mes] = competencia.split('-');
  const t = semAcento(tomador).split(/\s+/)[0]?.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'TOMADOR';
  return `${prefixo}-${t}_${mes}_${ano}`;
}
