import { gunzipSync, gzipSync } from 'node:zlib';
import { config } from '../config.js';

/**
 * Cliente da API do Sistema Nacional da NFS-e (Sefin Nacional).
 *
 * Contrato usado (manual da API v1.2 + guias de integracao): POST /nfse com JSON
 * { "dpsXmlGZipB64": "<DPS assinado, gzip, base64>" }; resposta sincrona com a NFS-e
 * (nfseXmlGZipB64 + chaveAcesso) ou a lista de erros. NAO foi possivel conferir o
 * swagger oficial sem certificado, por isso a leitura da resposta e defensiva e o
 * comando `npm run api-teste` existe para descobrir/confirmar o contrato no primeiro uso.
 */

export type AmbienteApi = 'treino' | 'producao';

export interface PedidoHttp {
  id: string;
  metodo: 'POST' | 'GET' | 'HEAD';
  url: string;
  corpo?: string;
  /** se informado no lugar de corpo: o processo de envio assina este DPS (arquivo) e monta o corpo */
  dpsEntrada?: string;
  dpsSaida?: string;
  algoritmo?: 'sha256' | 'sha1';
  /** apos um POST 201: o processo de envio tenta baixar o DANFSe oficial (PDF) desta base + /chave */
  danfseBase?: string;
  danfseSaida?: string;
}

export interface RespostaHttp {
  /** resultado do download do DANFSe oficial: 'ok' ou o motivo */
  danfse?: string;
  /** a assinatura falhou; nada foi enviado */
  erroAssinatura?: string;
  id: string;
  status?: number;
  corpo?: string;
  tipo?: string;
  erroRede?: string;
  /** apos um POST, falha de rede: nao se sabe se a nota foi gerada */
  ambiguo?: boolean;
}

/** Quem executa os pedidos HTTP com o certificado (real: Windows; teste: simulado). */
export type Transporte = (pedidos: PedidoHttp[]) => Promise<RespostaHttp[]>;

export function baseApi(ambiente: AmbienteApi): string {
  let base = ambiente === 'producao' ? config.NFSE_API_PRODUCAO : config.NFSE_API_TREINO;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return base;
}

export function baseDanfse(ambiente: AmbienteApi): string {
  let base = ambiente === 'producao' ? config.NFSE_DANFSE_PRODUCAO : config.NFSE_DANFSE_TREINO;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return base;
}

export function codificarDps(xmlAssinado: string): string {
  return gzipSync(Buffer.from(xmlAssinado, 'utf8')).toString('base64');
}

export function decodificarXml(base64Gzip: string): string {
  return gunzipSync(Buffer.from(base64Gzip, 'base64')).toString('utf8');
}

export function corpoDeEnvio(xmlAssinado: string): string {
  return JSON.stringify({ dpsXmlGZipB64: codificarDps(xmlAssinado) });
}

export function pedidoDeEnvio(id: string, ambiente: AmbienteApi, xmlAssinado: string): PedidoHttp {
  return { id, metodo: 'POST', url: `${baseApi(ambiente)}/nfse`, corpo: corpoDeEnvio(xmlAssinado) };
}

/** HEAD /dps/{id}: diz se existe NFS-e gerada para aquele DPS (qualquer certificado valido). */
/** A API de consulta quer so os 42 numeros do identificador, sem o prefixo "DPS" (confirmado: E2400). */
export function idParaConsulta(idDps: string): string {
  return idDps.replace(/^DPS/, "");
}

export function pedidoVerificarDps(id: string, ambiente: AmbienteApi, idDps: string): PedidoHttp {
  return { id, metodo: 'HEAD', url: `${baseApi(ambiente)}/dps/${idParaConsulta(idDps)}` };
}

export function pedidoConsultarNfse(id: string, ambiente: AmbienteApi, chave: string): PedidoHttp {
  return { id, metodo: 'GET', url: `${baseApi(ambiente)}/nfse/${chave}` };
}

export type Desfecho =
  | { tipo: 'gerada'; chave: string; idDps?: string; nfseXml?: string; nNFSe?: string; alertas: string[] }
  | { tipo: 'rejeitada'; status: number; erros: string[] }
  | { tipo: 'incerta'; motivo: string };

function texto(valor: unknown): string | undefined {
  return typeof valor === 'string' && valor.trim() !== '' ? valor.trim() : undefined;
}

/** Junta, de qualquer formato razoavel de resposta, as mensagens de erro ou alerta. */
export function extrairMensagens(json: unknown): string[] {
  const saida: string[] = [];
  const visitar = (no: unknown, profundidade: number): void => {
    if (profundidade > 4 || no === null || no === undefined) return;
    if (typeof no === 'string') {
      if (no.trim() !== '') saida.push(no.trim());
      return;
    }
    if (Array.isArray(no)) {
      for (const item of no) visitar(item, profundidade + 1);
      return;
    }
    if (typeof no === 'object') {
      const o = no as Record<string, unknown>;
      const codigo = texto(o.codigo) ?? texto(o.Codigo) ?? texto(o.code);
      const descricao = texto(o.descricao) ?? texto(o.Descricao) ?? texto(o.mensagem) ?? texto(o.message) ?? texto(o.detail);
      const complemento = texto(o.complemento) ?? texto(o.Complemento);
      if (codigo !== undefined || descricao !== undefined) {
        saida.push([codigo, descricao, complemento].filter((p) => p !== undefined).join(' - '));
        return;
      }
      for (const chave of ['erros', 'erro', 'errors', 'mensagens', 'alertas', 'detalhes']) {
        if (chave in o) visitar(o[chave], profundidade + 1);
      }
    }
  };
  if (typeof json === 'object' && json !== null) {
    const o = json as Record<string, unknown>;
    for (const chave of ['erros', 'erro', 'errors', 'mensagens']) if (chave in o) visitar(o[chave], 0);
    const titulo = texto(o.title) ?? texto(o.mensagem) ?? texto(o.message) ?? texto(o.detail);
    if (saida.length === 0 && titulo !== undefined) saida.push(titulo);
  }
  return saida;
}

function numeroDaNfse(xml: string): string | undefined {
  const abre = '<nNFSe>';
  const i = xml.indexOf(abre);
  if (i < 0) return undefined;
  return xml.slice(i + abre.length, xml.indexOf('</nNFSe>', i));
}

/**
 * Traduz a resposta do POST /nfse. Regra de ouro: so e "gerada" quando ha chave de acesso;
 * rede/5xx/corpo ilegivel sao "incerta" (a nota pode existir), nunca "rejeitada".
 */
export function interpretarEnvio(r: RespostaHttp): Desfecho {
  if (r.erroRede !== undefined) return { tipo: 'incerta', motivo: `falha de rede: ${r.erroRede}` };
  const status = r.status ?? 0;

  let json: unknown;
  try {
    json = r.corpo === undefined || r.corpo === '' ? undefined : JSON.parse(r.corpo);
  } catch {
    json = undefined;
  }
  const o = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : undefined;

  const chave = texto(o?.chaveAcesso) ?? texto(o?.ChaveAcesso);
  if (status >= 200 && status < 300 && chave !== undefined) {
    const b64 = texto(o?.nfseXmlGZipB64);
    let nfseXml: string | undefined;
    if (b64 !== undefined) {
      try {
        nfseXml = decodificarXml(b64);
      } catch {
        nfseXml = undefined;
      }
    }
    return {
      tipo: 'gerada',
      chave,
      idDps: texto(o?.idDps) ?? texto(o?.idDPS),
      ...(nfseXml !== undefined ? { nfseXml } : {}),
      ...(nfseXml !== undefined && numeroDaNfse(nfseXml) !== undefined ? { nNFSe: numeroDaNfse(nfseXml) as string } : {}),
      alertas: extrairMensagens(o?.alertas),
    };
  }

  if (status >= 400 && status < 500) {
    const erros = extrairMensagens(json);
    if (status === 401 || status === 403 || status === 496) {
      erros.unshift(`acesso recusado (HTTP ${status}): o servidor nao aceitou o certificado ou o caminho da API`);
    }
    return { tipo: 'rejeitada', status, erros: erros.length > 0 ? erros : [`HTTP ${status} sem mensagem`] };
  }

  return { tipo: 'incerta', motivo: `resposta inesperada (HTTP ${status}): ${(r.corpo ?? '').slice(0, 200)}` };
}
