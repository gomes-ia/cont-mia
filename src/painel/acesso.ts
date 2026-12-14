import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { pastaPerfil } from '../perfis.js';

/**
 * Acesso pela REDE (PAINEL_REDE=1): cada usuario tem uma senha (guardada so como hash scrypt em
 * dados/perfis/<id>/acesso.json) e, depois de entrar, so enxerga o proprio perfil. Quem abre pela
 * propria maquina (127.0.0.1) nao precisa de login, como sempre foi.
 */

const arquivo = (id: string): string => join(pastaPerfil(id), 'acesso.json');

export function temSenha(id: string): boolean {
  try {
    return existsSync(arquivo(id));
  } catch {
    return false;
  }
}

export function definirSenha(id: string, senha: string): void {
  if (senha.length < 8) throw new Error('a senha precisa ter pelo menos 8 caracteres');
  const sal = randomBytes(16);
  const hash = scryptSync(senha, sal, 32);
  mkdirSync(pastaPerfil(id), { recursive: true });
  writeFileSync(arquivo(id), JSON.stringify({ sal: sal.toString('hex'), hash: hash.toString('hex') }), 'utf8');
}

export function conferirSenha(id: string, senha: string): boolean {
  if (!temSenha(id)) return false;
  const { sal, hash } = JSON.parse(readFileSync(arquivo(id), 'utf8')) as { sal: string; hash: string };
  const calculado = scryptSync(senha, Buffer.from(sal, 'hex'), 32);
  return timingSafeEqual(calculado, Buffer.from(hash, 'hex'));
}

// ---- sessoes: gravadas em disco (so o hash do token), duram 90 dias e renovam a cada uso ----
// Reiniciar o app ou fechar o navegador NAO desloga ninguem; "Sair" desloga so aquele aparelho.

const VALIDADE_MS = 90 * 24 * 60 * 60_000;
const ARQUIVO_SESSOES = join(process.env.PERFIS_DIR ?? join('dados', 'perfis'), '..', 'sessoes.json');
type Registro = { perfilId: string; expira: number };
const hashDe = (token: string): string => createHash('sha256').update(token).digest('hex');

function lerSessoes(): Record<string, Registro> {
  try {
    return existsSync(ARQUIVO_SESSOES) ? (JSON.parse(readFileSync(ARQUIVO_SESSOES, 'utf8')) as Record<string, Registro>) : {};
  } catch {
    return {};
  }
}

function gravarSessoes(s: Record<string, Registro>): void {
  mkdirSync(join(ARQUIVO_SESSOES, '..'), { recursive: true });
  const agora = Date.now();
  const vivas = Object.fromEntries(Object.entries(s).filter(([, r]) => r.expira > agora));
  writeFileSync(ARQUIVO_SESSOES, JSON.stringify(vivas), 'utf8');
}

export function criarSessao(perfilId: string): string {
  const token = randomBytes(32).toString('hex');
  const s = lerSessoes();
  s[hashDe(token)] = { perfilId, expira: Date.now() + VALIDADE_MS };
  gravarSessoes(s);
  return token;
}

export function sessaoDoPedido(req: IncomingMessage): { token: string; perfilId: string } | undefined {
  const cookie = req.headers.cookie ?? '';
  const m = /(?:^|;\s*)contmia=([0-9a-f]{64})/.exec(cookie);
  const token = m?.[1];
  if (token === undefined) return undefined;
  const s = lerSessoes();
  const r = s[hashDe(token)];
  if (r === undefined || r.expira < Date.now()) return undefined;
  // renova (sessao deslizante) quando faltar menos de 80 dos 90 dias
  if (r.expira - Date.now() < VALIDADE_MS - 10 * 24 * 60 * 60_000) {
    s[hashDe(token)] = { perfilId: r.perfilId, expira: Date.now() + VALIDADE_MS };
    gravarSessoes(s);
  }
  return { token, perfilId: r.perfilId };
}

export function encerrarSessao(token: string): void {
  const s = lerSessoes();
  delete s[hashDe(token)];
  gravarSessoes(s);
}

export const cookieDaSessao = (token: string): string => `contmia=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${VALIDADE_MS / 1000}`;
export const cookieEncerrado = 'contmia=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';

// ---- limite de tentativas: 5 erros em 10 minutos travam aquele IP por 10 minutos ----

const falhas = new Map<string, number[]>();

export function tentativasEsgotadas(ip: string): boolean {
  const agora = Date.now();
  const recentes = (falhas.get(ip) ?? []).filter((t) => agora - t < 10 * 60_000);
  falhas.set(ip, recentes);
  return recentes.length >= 5;
}

export function registrarFalha(ip: string): void {
  falhas.set(ip, [...(falhas.get(ip) ?? []), Date.now()]);
}

export function limparFalhas(ip: string): void {
  falhas.delete(ip);
}

// ---- origem da requisicao ----

export function ehLocal(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

/** Quem esta na LAN: 10.x, 172.16-31.x, 192.168.x (ou a propria maquina). Tailscale/VPN (100.64/10) e a internet ficam de fora. */
export function origemDaLan(req: IncomingMessage): boolean {
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  return /^(10\.|192\.168\.)/.test(ip) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip);
}

/** Host de rede privada (192.168.x, 10.x, 172.16-31.x), nome da maquina ou .local. Nada de nome publico. */
export function hostDeRedeInterna(host: string): boolean {
  const h = host.split(':')[0] ?? '';
  if (/^(10\.|192\.168\.)/.test(h) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(h)) return true;
  return /^[a-z0-9-]+(\.local)?$/i.test(h) && !/^\d+$/.test(h);
}
