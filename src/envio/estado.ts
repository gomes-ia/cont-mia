import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AmbienteApi } from '../api/nacional.js';

/**
 * Estado do envio de UM perfil, em <pasta do perfil>/estado/envios.json. E o que impede:
 *  - emitir a mesma nota duas vezes (uma nota por ambiente + competencia + cliente);
 *  - reutilizar o numero de um DPS (cada DPS da serie do sistema e unico, para sempre).
 */

export type SituacaoNota = 'enviando' | 'gerada' | 'rejeitada' | 'incerta';

export interface RegistroNota {
  ambiente: AmbienteApi;
  competencia: string;
  modeloId: string;
  /** nome do cliente, para a lista de notas emitidas */
  cliente?: string;
  valor?: number;
  serie: string;
  nDPS: number;
  idDps: string;
  situacao: SituacaoNota;
  chave?: string;
  nNFSe?: string;
  erros?: string[];
  arquivoXml?: string;
  arquivoPdf?: string;
  /** como foi emitida: pelo app (API) ou no portal (informada pela pessoa) */
  origem?: 'api' | 'portal';
  atualizadoEm: string;
}

export interface EstadoEnvios {
  /** proximo nDPS por "ambiente:serie" */
  proximoDps: Record<string, number>;
  notas: Record<string, RegistroNota>;
}

export const chaveNota = (ambiente: AmbienteApi, competencia: string, modeloId: string): string =>
  `${ambiente}:${competencia}:${modeloId}`;

const arquivo = (pasta: string): string => join(pasta, 'envios.json');

export function lerEnvios(pasta: string): EstadoEnvios {
  if (!existsSync(arquivo(pasta))) return { proximoDps: {}, notas: {} };
  return JSON.parse(readFileSync(arquivo(pasta), 'utf8')) as EstadoEnvios;
}

/** Grava por arquivo temporario + rename, para nunca deixar o estado pela metade. */
export function salvarEnvios(pasta: string, estado: EstadoEnvios): void {
  mkdirSync(pasta, { recursive: true });
  const temporario = `${arquivo(pasta)}.tmp`;
  writeFileSync(temporario, JSON.stringify(estado, null, 2), 'utf8');
  renameSync(temporario, arquivo(pasta));
}

/** Numero que o proximo DPS vai receber. NAO consome: gerar/descartar notas nunca queima numero. */
export function proximoNDps(estado: EstadoEnvios, ambiente: AmbienteApi, serie: string): number {
  return estado.proximoDps[`${ambiente}:${serie}`] ?? 1;
}

/** Reserva o proximo numero de DPS e ja grava: numero reservado nunca e reaproveitado. */
export function reservarNDps(pasta: string, estado: EstadoEnvios, ambiente: AmbienteApi, serie: string): number {
  const chave = `${ambiente}:${serie}`;
  const numero = estado.proximoDps[chave] ?? 1;
  estado.proximoDps[chave] = numero + 1;
  salvarEnvios(pasta, estado);
  return numero;
}

/** Proximo numero esperado do portal: maior nNFSe ja registrado + 1 (so contam notas de producao). */
export function proximoNumeroDoPortal(estado: EstadoEnvios): number {
  let maior = 0;
  for (const n of Object.values(estado.notas)) {
    if (n.ambiente !== 'producao' || n.situacao !== 'gerada') continue;
    const num = Number(n.nNFSe);
    if (Number.isInteger(num) && num > maior) maior = num;
  }
  return maior + 1;
}
