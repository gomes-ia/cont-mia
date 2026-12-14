import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { networkInterfaces } from 'node:os';
import { conferirSenha, cookieDaSessao, cookieEncerrado, criarSessao, ehLocal, encerrarSessao, hostDeRedeInterna, origemDaLan, limparFalhas, registrarFalha, sessaoDoPedido, temSenha, tentativasEsgotadas } from './acesso.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { config } from '../config.js';
import { carregarTodosModelos, modeloSchema, removerModelo, salvarModelo, type Modelo } from '../modelos.js';
import {
  carregarPerfil,
  criarPerfil,
  idDoNome,
  listarPerfis,
  pastaEstadoPerfil,
  salvarPerfil,
  type Perfil,
} from '../perfis.js';
import { derParaPem, inspecionarWindows, type InfoWindows } from '../assinatura/windows.js';
import type { AmbienteApi } from '../api/nacional.js';
import {
  emitirLote,
  lerLote,
  moldeDeModelo,
  prepararLote,
  descartarLote,
  desfazerRegistroDoPortal,
  limparTreino,
  registrarEmitidaNoPortal,
  verificarIncertas,
  type Dependencias,
  type EntradaManual,
} from '../envio/lote.js';
import { chaveNota, lerEnvios } from '../envio/estado.js';
import { criarZip } from '../zip.js';
import { importarNotaDoPortal } from '../envio/portal.js';
import { completarComNfseXml, dadosDePrevia, gerarPdfDanfse, htmlDanfse, nomeBaseDoArquivo, prefixoDoArquivo } from '../danfse.js';
import {
  assinadorSimulado,
  criarAssinadorWindows,
  criarTransporteSimulado,
  criarTransporteWindows,
} from '../envio/transporte.js';
import { nomeDoMunicipio } from '../municipios.js';
import { documentoValido, soDigitos } from '../validacao.js';

/**
 * Servidor local do app. Escuta SO em 127.0.0.1, recusa Host/Origin de fora (quem emite nota
 * fiscal nao pode ser acionado por outra pagina aberta no navegador) e executa uma operacao
 * por vez (cada uma pode abrir a janela do PIN). Cada pedido diz de qual perfil e.
 *
 * uso: npm run painel                 (real: certificado do Windows, API do Sistema Nacional)
 *      npm run painel -- --simulado   (so para testar a tela: nada e assinado nem enviado)
 */

const PASTA = dirname(fileURLToPath(import.meta.url));
const PORTA = Number(process.env.PAINEL_PORTA ?? 5757);
const REDE = process.env.PAINEL_REDE === '1';
const ENDERECO = REDE ? '0.0.0.0' : '127.0.0.1';

/** Quem esta fazendo o pedido: a propria maquina (sem login) ou a rede (com login, so o proprio perfil). */
const contexto = new AsyncLocalStorage<{ remoto: boolean; perfilId?: string }>();
const SIMULADO = process.argv.includes('--simulado');

let ocupado = false;
const cacheCertificado = new Map<string, { em: number; info: InfoWindows | null; erro?: string }>();

const ESTATICOS: Record<string, { arquivo: string; tipo: string }> = {
  '/manifest.webmanifest': { arquivo: 'manifest.webmanifest', tipo: 'application/manifest+json; charset=utf-8' },
  '/sw.js': { arquivo: 'sw.js', tipo: 'text/javascript; charset=utf-8' },
  '/icone.svg': { arquivo: 'icone.svg', tipo: 'image/svg+xml' },
};

function hostPermitido(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').split(':')[0];
  if (host === '127.0.0.1' || host === 'localhost') return true;
  // pela rede interna: so nomes/enderecos de rede privada (nunca um nome publico apontando para ca)
  return REDE && !ehLocal(req) && hostDeRedeInterna(req.headers.host ?? '');
}

/** Navegadores mandam Origin em POST; se vier, tem que ser o proprio app. */
function origemPermitida(req: IncomingMessage): boolean {
  const origem = req.headers.origin;
  if (origem === undefined) return true;
  if (origem === `http://127.0.0.1:${PORTA}` || origem === `http://localhost:${PORTA}`) return true;
  // pela rede: a origem tem que ser o mesmo host que o navegador usou para chegar aqui
  return REDE && origem === `http://${req.headers.host ?? ''}`;
}

async function certificado(perfil: Perfil): Promise<InfoWindows | null> {
  if (SIMULADO || process.platform !== 'win32' || perfil.emissao.metodo !== 'certificado') return null;
  const cache = cacheCertificado.get(perfil.empresa.cnpj);
  if (cache !== undefined && Date.now() - cache.em < 5 * 60_000) return cache.info;
  try {
    const info = await inspecionarWindows({ cnpj: perfil.empresa.cnpj });
    cacheCertificado.set(perfil.empresa.cnpj, { em: Date.now(), info });
    return info;
  } catch (erro) {
    cacheCertificado.set(perfil.empresa.cnpj, { em: Date.now(), info: null, erro: (erro as Error).message });
    return null;
  }
}

async function dependencias(perfil: Perfil): Promise<Dependencias> {
  if (SIMULADO) return { assinar: assinadorSimulado, transporte: criarTransporteSimulado() };
  if (perfil.emissao.metodo !== 'certificado') {
    // perfis gov.br so preparam: nada e assinado nem enviado
    return { assinar: assinadorSimulado, transporte: criarTransporteSimulado() };
  }
  const info = await certificado(perfil);
  if (info === null) {
    throw new Error(
      cacheCertificado.get(perfil.empresa.cnpj)?.erro ?? 'Certificado da empresa nao encontrado no Windows. Conecte o token e tente de novo.',
    );
  }
  return {
    assinar: criarAssinadorWindows(info.thumbprint),
    transporte: criarTransporteWindows(info.thumbprint),
    certificadoPem: derParaPem(info.pem),
  };
}

async function lerCorpo(req: IncomingMessage, limite = 1_000_000): Promise<Record<string, unknown>> {
  const pedacos: Buffer[] = [];
  let total = 0;
  for await (const pedaco of req) {
    total += (pedaco as Buffer).length;
    if (total > limite) throw new Error('corpo grande demais');
    pedacos.push(pedaco as Buffer);
  }
  const texto = Buffer.concat(pedacos).toString('utf8');
  return texto === '' ? {} : (JSON.parse(texto) as Record<string, unknown>);
}

function json(res: ServerResponse, status: number, corpo: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(corpo));
}

function texto(res: ServerResponse, conteudo: string): void {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(conteudo);
}

const ambienteDe = (valor: unknown): AmbienteApi => (valor === 'producao' ? 'producao' : 'treino');
const brl = (v: number): string => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Operacoes que mudam coisas: uma por vez. */
async function exclusivo(res: ServerResponse, tarefa: () => Promise<object>): Promise<void> {
  if (ocupado) {
    json(res, 409, { ok: false, mensagem: 'Ja existe uma operacao em andamento (talvez esperando o PIN). Aguarde terminar.' });
    return;
  }
  ocupado = true;
  try {
    json(res, 200, { ok: true, ...(await tarefa()) });
  } catch (erro) {
    json(res, 400, { ok: false, mensagem: mensagemDe(erro) });
  } finally {
    ocupado = false;
  }
}

/** Erros do zod viram frases legiveis. */
function mensagemDe(erro: unknown): string {
  const e = erro as { issues?: Array<{ path: Array<string | number>; message: string }>; message?: string };
  if (Array.isArray(e.issues)) return e.issues.map((p) => `${p.path.join('.') || 'dados'}: ${p.message}`).join('; ');
  return e.message ?? 'erro inesperado';
}

/** Pela rede, so o proprio perfil e so se ele emitir pelo portal (certificado/token so na maquina do titular). */
function garantirPermissao(id: string): void {
  const c = contexto.getStore();
  if (c?.remoto !== true) return;
  if (c.perfilId !== id) throw new Error('sem permissao para este usuario');
  if (carregarPerfil(id).emissao.metodo === 'certificado') throw new Error('este usuario so funciona na maquina do titular');
}

function perfilDoPedido(fonte: URLSearchParams | Record<string, unknown>): Perfil {
  const id = String((fonte instanceof URLSearchParams ? fonte.get('perfil') : fonte.perfil) ?? '');
  garantirPermissao(id);
  return carregarPerfil(id);
}

function resumoDoPerfil(p: Perfil): object {
  const c = p.empresa.cnpj;
  const cnpj = c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c;
  const mei = p.empresa.regime === 'mei';
  const nomeCurto = p.empresa.razaoSocial.replace(/^[0-9]{2}\.[0-9]{3}\.[0-9]{3} /, '').replace(/ (LTDA|S\.?A\.?|EIRELI|ME)$/i, '');
  return { id: p.id, nome: p.nome, regime: p.empresa.regime, metodo: p.emissao.metodo, razaoSocial: p.empresa.razaoSocial, nomeFantasia: p.empresa.nomeFantasia, cnpj, rotulo: mei ? `MEI · ${cnpj}` : nomeCurto, tituloCartao: nomeCurto, subCartao: mei ? `MEI · ${cnpj}` : `Simples Nacional · ${cnpj}` };
}

function clienteParaTela(m: Modelo): object {
  const e = m.tomador.endereco;
  return {
    id: m.id,
    nome: m.tomador.razaoSocial,
    cpfCnpj: m.tomador.cpfCnpj,
    email: m.tomador.contato?.email ?? '',
    valor: Math.round(m.servico.quantidade * m.servico.valorUnitario * 100) / 100,
    descricao: m.servico.discriminacao,
    ativo: m.ativo,
    cidade: nomeDoMunicipio(e?.codigoMunicipio) || (e?.uf ?? ''),
    endereco: e ?? null,
  };
}

const ORDEM_CLIENTES = ['esapiens', 'orbe', 'eroprime'];
const posicao = (id: string): number => (ORDEM_CLIENTES.indexOf(id) === -1 ? 99 : ORDEM_CLIENTES.indexOf(id));
const ordenar = (a: Modelo, b: Modelo): number => posicao(a.id) - posicao(b.id) || a.id.localeCompare(b.id);

interface ClienteEntrada {
  id?: string;
  nome: string;
  cpfCnpj: string;
  email?: string;
  valor: number;
  descricao?: string;
  ativo?: boolean;
  endereco?: { endereco: string; numero: string; bairro: string; codigoMunicipio: number; uf: string; cep: string };
}

function construirCliente(perfil: Perfil, entrada: ClienteEntrada): Modelo {
  const doc = soDigitos(entrada.cpfCnpj);
  if (!documentoValido(doc)) throw new Error('CPF/CNPJ invalido (confira os digitos)');
  if (String(entrada.nome ?? '').trim() === '') throw new Error('informe o nome do cliente');
  if (!(Number(entrada.valor) > 0)) throw new Error('o valor mensal precisa ser maior que zero');

  const existentes = carregarTodosModelos(perfil.id);
  const atual = entrada.id !== undefined ? existentes.find((m) => m.id === entrada.id) : undefined;
  let id = atual?.id;
  if (id === undefined) {
    const base = idDoNome(entrada.nome).slice(0, 36) || 'cliente';
    id = base;
    for (let n = 2; existentes.some((m) => m.id === id); n += 1) id = `${base.slice(0, 32)}-${n}`;
    if (id.length < 2) id = `cl-${id}`;
  }
  const molde = moldeDeModelo(perfil);
  const base = atual ?? { ...molde, id, descricao: entrada.nome.trim(), tomador: { cpfCnpj: doc, razaoSocial: entrada.nome.trim() } };

  return modeloSchema.parse({
    ...base,
    id,
    descricao: entrada.nome.trim(),
    ativo: entrada.ativo ?? atual?.ativo ?? true,
    tomador: {
      cpfCnpj: doc,
      razaoSocial: entrada.nome.trim(),
      ...(entrada.endereco !== undefined ? { endereco: entrada.endereco } : atual?.tomador.endereco !== undefined ? { endereco: atual.tomador.endereco } : {}),
      ...(entrada.email !== undefined && entrada.email.trim() !== '' ? { contato: { email: entrada.email.trim() } } : {}),
    },
    servico: {
      ...base.servico,
      quantidade: 1,
      valorUnitario: Number(entrada.valor),
      discriminacao: (entrada.descricao ?? '').trim() || base.servico.discriminacao,
      issRetido: false,
    },
  });
}

function ultimoLote(perfil: Perfil): { id: string; competencia: string; boletos: string } | null {
  const pasta = join(pastaEstadoPerfil(perfil.id), 'lotes');
  if (!existsSync(pasta)) return null;
  const ids = readdirSync(pasta).filter((a) => a.endsWith('.json')).map((a) => a.replace('.json', '')).sort();
  const id = ids[ids.length - 1];
  if (id === undefined) return null;
  const lote = lerLote(perfil, id);
  const prontos = lote.itens.filter((i) => i.boleto !== undefined && i.situacao !== 'invalida');
  const total = prontos.reduce((s, i) => s + i.valor, 0);
  return { id, competencia: lote.competencia, boletos: prontos.map((i) => i.boleto).join('') + `TOTAL: R$ ${brl(total)}\n` };
}

async function tratar(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!hostPermitido(req) || !origemPermitida(req)) {
    res.writeHead(403).end('Acesso negado');
    return;
  }
  if (!origemDaLan(req)) {
    // so a rede local (LAN): VPN, Tailscale e internet nunca entram
    res.writeHead(403).end('Acesso negado');
    return;
  }
  const remoto = !ehLocal(req);
  const sessao = remoto ? sessaoDoPedido(req) : undefined;
  await contexto.run({ remoto, ...(sessao !== undefined ? { perfilId: sessao.perfilId } : {}) }, () => tratarComContexto(req, res, remoto, sessao));
}

async function tratarComContexto(req: IncomingMessage, res: ServerResponse, remoto: boolean, sessao: { token: string; perfilId: string } | undefined): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${ENDERECO}:${PORTA}`);
  const rota = url.pathname;
  const get = req.method === 'GET';
  const post = req.method === 'POST';

  if (remoto) {
    if (post && rota === '/api/login') {
      const corpo = await lerCorpo(req);
      const ip = req.socket.remoteAddress ?? '?';
      const id = String(corpo.perfil ?? '');
      if (tentativasEsgotadas(ip)) {
        json(res, 429, { ok: false, mensagem: 'Muitas tentativas erradas. Espere 10 minutos.' });
        return;
      }
      let ok = false;
      try {
        ok = carregarPerfil(id).emissao.metodo !== 'certificado' && temSenha(id) && conferirSenha(id, String(corpo.senha ?? ''));
      } catch {
        ok = false;
      }
      if (!ok) {
        registrarFalha(ip);
        json(res, 401, { ok: false, mensagem: 'Usuario ou senha incorretos.' });
        return;
      }
      limparFalhas(ip);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': cookieDaSessao(criarSessao(id)) });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (post && rota === '/api/logout') {
      if (sessao !== undefined) encerrarSessao(sessao.token);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': cookieEncerrado });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (get && rota === '/api/sessao') {
      const todos = listarPerfis().filter((p) => p.emissao.metodo !== 'certificado' && temSenha(p.id));
      const visiveis = sessao !== undefined ? todos.filter((p) => p.id === sessao.perfilId) : todos;
      json(res, 200, { ok: true, simulado: SIMULADO, remoto: true, logado: sessao?.perfilId ?? null, perfis: sessao !== undefined ? visiveis.map(resumoDoPerfil) : visiveis.map((p) => ({ id: p.id, rotulo: (resumoDoPerfil(p) as { rotulo: string }).rotulo })) });
      return;
    }
    if (rota.startsWith('/api/') && sessao === undefined) {
      json(res, 401, { ok: false, login: true, mensagem: 'Entre com o seu usuario e senha.' });
      return;
    }
    if (post && rota === '/api/perfis') {
      json(res, 403, { ok: false, mensagem: 'Cadastrar usuarios so e possivel na maquina do titular.' });
      return;
    }
  }

  if (get && (rota === '/' || rota === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(await readFile(join(PASTA, 'index.html'), 'utf8'));
    return;
  }
  const estatico = get ? ESTATICOS[rota] : undefined;
  if (estatico !== undefined) {
    res.writeHead(200, { 'Content-Type': estatico.tipo, 'Cache-Control': 'no-cache' });
    res.end(await readFile(join(PASTA, estatico.arquivo)));
    return;
  }

  // ---------------- sessao e perfis ----------------
  if (get && rota === '/api/sessao') {
    json(res, 200, { ok: true, simulado: SIMULADO, perfis: listarPerfis().map(resumoDoPerfil) });
    return;
  }

  if (get && rota === '/api/perfil') {
    const perfil = perfilDoPedido(url.searchParams);
    const info = await certificado(perfil);
    const agora = new Date();
    json(res, 200, {
      ok: true,
      simulado: SIMULADO,
      perfil,
      certificado:
        perfil.emissao.metodo !== 'certificado'
          ? null
          : info === null
            ? { ok: false, motivo: SIMULADO ? 'modo simulado' : (cacheCertificado.get(perfil.empresa.cnpj)?.erro ?? 'nao encontrado no Windows') }
            : { ok: true, titular: info.subject.replace('CN=', '').split(',')[0], validoAte: info.notAfter, token: info.ehToken },
      clientes: carregarTodosModelos(perfil.id).sort(ordenar).map(clienteParaTela),
      ano: agora.getFullYear(),
      mes: agora.getMonth() + 1,
      hoje: agora.toLocaleDateString('sv-SE'),
    });
    return;
  }

  if (post && rota === '/api/perfis') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const bruto = { ordem: listarPerfis().length + 1, ...(corpo.perfil as object) } as { id?: string; nome?: string };
      const id = bruto.id ?? idDoNome(String(bruto.nome ?? ''));
      const criado = criarPerfil({ ...bruto, id });
      return { perfil: resumoDoPerfil(criado) };
    });
    return;
  }

  if (post && rota === '/api/perfil') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      garantirPermissao(String(corpo.id ?? ''));
      const atual = carregarPerfil(String(corpo.id ?? ''));
      const novo = { ...(corpo.perfil as object), id: atual.id, ordem: atual.ordem } as Perfil;
      salvarPerfil(novo);
      cacheCertificado.delete(atual.empresa.cnpj);
      return { perfil: resumoDoPerfil(carregarPerfil(atual.id)) };
    });
    return;
  }

  // ---------------- clientes ----------------
  if (post && rota === '/api/clientes') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      const modelo = construirCliente(perfil, corpo.cliente as ClienteEntrada);
      salvarModelo(perfil.id, modelo);
      return { cliente: clienteParaTela(modelo) };
    });
    return;
  }

  if (post && rota === '/api/clientes/remover') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      removerModelo(perfil.id, String(corpo.id ?? ''));
      return {};
    });
    return;
  }

  // ---------------- notas ----------------
  if (post && rota === '/api/gerar') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      const deps = await dependencias(perfil);
      const itens = (Array.isArray(corpo.itens) ? corpo.itens : []) as Array<{ id: string; valor?: number }>;
      const ambiente = perfil.emissao.metodo === 'govbr' ? 'producao' : ambienteDe(corpo.ambiente);
      const lote = await prepararLote(
        perfil,
        {
          ambiente,
          ano: Number(corpo.ano),
          mes: Number(corpo.mes),
          itens: itens.map((i) => ({ modeloId: String(i.id), ...(typeof i.valor === 'number' ? { valor: i.valor } : {}) })),
          ...(corpo.manual !== undefined ? { manual: corpo.manual as EntradaManual } : {}),
        },
        deps,
      );
      // a tela nao precisa dos caminhos de arquivo
      return {
        lote: {
          ...lote,
          itens: lote.itens.map(({ arquivoDps, arquivoAssinado, ficha, boleto, ...resto }) => ({
            ...resto,
            temFicha: ficha !== undefined,
            temXml: false,
          })),
        },
      };
    });
    return;
  }

  if (post && rota === '/api/emitir') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      return { resultados: await emitirLote(perfil, String(corpo.lote), await dependencias(perfil)) };
    });
    return;
  }

  if (post && rota === '/api/limpar-treino') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => limparTreino(perfilDoPedido(corpo)));
    return;
  }

  // todos os PDFs e XMLs das notas emitidas de um lote, num ZIP
  if (get && rota === '/api/baixar-tudo') {
    const perfil = perfilDoPedido(url.searchParams);
    const lote = lerLote(perfil, url.searchParams.get('lote') ?? '');
    const notas = lerEnvios(pastaEstadoPerfil(perfil.id)).notas;
    const arquivos: Array<{ nome: string; dados: Buffer }> = [];
    for (const item of lote.itens) {
      const n = notas[chaveNota(lote.ambiente, lote.competencia, item.modeloId)];
      if (n?.situacao !== 'gerada') continue;
      for (const caminho of [n.arquivoPdf, n.arquivoXml]) {
        if (caminho !== undefined && existsSync(caminho)) arquivos.push({ nome: basename(caminho), dados: readFileSync(caminho) });
      }
    }
    if (arquivos.length === 0) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Nenhuma nota emitida neste lote.');
      return;
    }
    const [ano, mes] = lote.competencia.split('-');
    const nomeZip = `${prefixoDoArquivo(perfil.empresa.razaoSocial)}_${mes}_${ano}.zip`;
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${nomeZip}"`, 'Cache-Control': 'no-store' });
    res.end(criarZip(arquivos));
    return;
  }

  if (post && rota === '/api/descartar') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      descartarLote(perfilDoPedido(corpo), String(corpo.lote));
      return {};
    });
    return;
  }

  // perfil gov.br: o usuario envia o XML (e o PDF) que baixou do portal; o app le o numero e confere
  if (post && rota === '/api/portal/importar') {
    const corpo = await lerCorpo(req, 12_000_000);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      const lote = lerLote(perfil, String(corpo.lote));
      const item = lote.itens.find((i) => i.modeloId === String(corpo.item));
      if (item === undefined) throw new Error('cliente nao encontrado neste lote');
      const xml = String(corpo.xml ?? '');
      if (xml.trim() === '') throw new Error('envie o arquivo XML da nota');
      const pdf = typeof corpo.pdfBase64 === 'string' && corpo.pdfBase64 !== '' ? Buffer.from(corpo.pdfBase64, 'base64') : undefined;
      if (pdf !== undefined && pdf.subarray(0, 4).toString('latin1') !== '%PDF') throw new Error('o arquivo enviado como PDF nao e um PDF');
      return importarNotaDoPortal(perfil, {
        xml,
        modeloId: item.modeloId,
        ...(pdf !== undefined ? { pdf } : {}),
        esperado: { valor: item.valor, cnpjTomador: item.cnpj, competencia: lote.competencia },
      });
    });
    return;
  }

  if (post && rota === '/api/portal/desfazer') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      const lote = lerLote(perfil, String(corpo.lote));
      desfazerRegistroDoPortal(perfil, lote.ambiente, lote.competencia, String(corpo.item));
      return {};
    });
    return;
  }

  if (post && rota === '/api/portal/registrar') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      registrarEmitidaNoPortal(perfil, String(corpo.lote), String(corpo.item), String(corpo.numero ?? ''));
      return {};
    });
    return;
  }

  if (post && rota === '/api/verificar') {
    const corpo = await lerCorpo(req);
    await exclusivo(res, async () => {
      const perfil = perfilDoPedido(corpo);
      const deps = await dependencias(perfil);
      return { resultados: await verificarIncertas(perfil, ambienteDe(corpo.ambiente), deps.transporte) };
    });
    return;
  }

  if (get && rota === '/api/notas') {
    const perfil = perfilDoPedido(url.searchParams);
    const notas = Object.values(lerEnvios(pastaEstadoPerfil(perfil.id)).notas)
      .filter((n) => n.situacao === 'gerada')
      .sort((a, b) => b.atualizadoEm.localeCompare(a.atualizadoEm));
    json(res, 200, { ok: true, notas });
    return;
  }

  if (get && rota === '/api/inicio') {
    const perfil = perfilDoPedido(url.searchParams);
    const agora = new Date();
    const competencia = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}`;
    const notas = lerEnvios(pastaEstadoPerfil(perfil.id)).notas;
    const clientes = carregarTodosModelos(perfil.id)
      .filter((m) => m.ativo)
      .sort(ordenar)
      .map((m) => {
        const n = notas[`producao:${competencia}:${m.id}`];
        return {
          id: m.id,
          nome: m.tomador.razaoSocial,
          valor: Math.round(m.servico.quantidade * m.servico.valorUnitario * 100) / 100,
          emitida: n?.situacao === 'gerada',
          nNFSe: n?.nNFSe ?? null,
        };
      });
    json(res, 200, { ok: true, competencia, clientes });
    return;
  }

  if (get && rota === '/api/cobrancas') {
    const perfil = perfilDoPedido(url.searchParams);
    json(res, 200, { ok: true, lote: ultimoLote(perfil) });
    return;
  }

  if (get && rota === '/api/ficha') {
    const perfil = perfilDoPedido(url.searchParams);
    const lote = lerLote(perfil, url.searchParams.get('lote') ?? '');
    texto(res, lote.itens.find((i) => i.modeloId === url.searchParams.get('item'))?.ficha ?? 'sem ficha');
    return;
  }

  if (get && rota === '/api/boletos') {
    const perfil = perfilDoPedido(url.searchParams);
    const lote = lerLote(perfil, url.searchParams.get('lote') ?? '');
    const prontos = lote.itens.filter((i) => i.boleto !== undefined && i.situacao !== 'invalida');
    texto(res, prontos.map((i) => i.boleto).join('') + `TOTAL: R$ ${brl(prontos.reduce((s, i) => s + i.valor, 0))}\n`);
    return;
  }

  // PDF e XML da nota: depois de emitida, os arquivos gravados na emissao; antes, uma PREVIA em PDF.
  if (get && (rota === '/api/pdf' || rota === '/api/xml' || rota === '/api/nota')) {
    const perfil = perfilDoPedido(url.searchParams);
    const lote = lerLote(perfil, url.searchParams.get('lote') ?? '');
    const item = lote.itens.find((i) => i.modeloId === url.searchParams.get('item'));
    if (item === undefined) {
      res.writeHead(404).end('nao encontrado');
      return;
    }
    const registro = lerEnvios(pastaEstadoPerfil(perfil.id)).notas[chaveNota(lote.ambiente, lote.competencia, item.modeloId)];
    const base = nomeBaseDoArquivo(prefixoDoArquivo(perfil.empresa.razaoSocial), item.razaoSocial, lote.competencia);
    const baixar = url.searchParams.get('baixar') === '1';

    if (rota === '/api/nota') {
      // a nota na tela (HTML, igual ao PDF): funciona em qualquer navegador, sem depender do leitor de PDF
      if (item.previa === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('sem dados');
        return;
      }
      let dados = dadosDePrevia(item.previa, lote.ambiente);
      if (registro?.situacao === 'gerada') {
        dados = { ...dados, emitida: true, ...(registro.nNFSe !== undefined ? { nNFSe: registro.nNFSe } : {}), ...(registro.chave !== undefined ? { chave: registro.chave } : {}) };
        if (registro.arquivoXml !== undefined && existsSync(registro.arquivoXml)) dados = completarComNfseXml(dados, readFileSync(registro.arquivoXml, 'utf8'));
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(htmlDanfse(dados));
      return;
    }

    if (rota === '/api/xml') {
      const arquivo = registro?.situacao === 'gerada' ? registro.arquivoXml : undefined;
      if (arquivo === undefined || !existsSync(arquivo)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('O XML da NFS-e so existe depois que a nota for emitida.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="${basename(arquivo)}"` });
      res.end(readFileSync(arquivo));
      return;
    }

    let arquivo = registro?.situacao === 'gerada' ? registro.arquivoPdf : undefined;
    let nomeSaida = arquivo !== undefined ? basename(arquivo) : `PREVIA_${base}.pdf`;
    if (arquivo === undefined || !existsSync(arquivo)) {
      if (item.previa === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('sem dados para o PDF');
        return;
      }
      const pasta = join('saida', 'envios', perfil.id, 'previas');
      mkdirSync(pasta, { recursive: true });
      arquivo = join(pasta, `${lote.id}-${item.modeloId}.pdf`);
      if (!existsSync(arquivo) || statSync(arquivo).size === 0) await gerarPdfDanfse(dadosDePrevia(item.previa, lote.ambiente), arquivo);
      nomeSaida = `PREVIA_${base}.pdf`;
    }
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `${baixar ? 'attachment' : 'inline'}; filename="${nomeSaida}"`, 'Cache-Control': 'no-store' });
    res.end(readFileSync(arquivo));
    return;
  }

  json(res, 404, { ok: false, mensagem: 'rota inexistente' });
}

const servidor = createServer((req, res) => {
  void tratar(req, res).catch((erro: unknown) => {
    if (!res.headersSent) json(res, 400, { ok: false, mensagem: mensagemDe(erro) });
  });
});

servidor.listen(PORTA, ENDERECO, () => {
  console.log(`\nApp em http://localhost:${PORTA}`);
  if (REDE) {
    const ips = Object.values(networkInterfaces()).flat().filter((i) => i?.family === 'IPv4' && !i.internal).map((i) => i?.address);
    console.log(`REDE INTERNA LIGADA: outros aparelhos da casa acessam por ${ips.map((ip) => `http://${ip}:${PORTA}`).join(' ou ')}`);
    console.log('Pela rede so entram usuarios com senha (npm run senha -- <perfil>) e so veem o proprio perfil.');
  }
  console.log(SIMULADO ? 'MODO SIMULADO: nada e assinado nem enviado.' : 'Modo real: certificado do Windows e API do Sistema Nacional (padrao: TREINO).');
  console.log(`Perfis: ${listarPerfis().map((p) => p.nome).join(', ') || '(nenhum)'}`);
  console.log(`Pasta de notas: ${config.PASTA_NOTAS ?? '(nao configurada)'}`);
  if (!REDE) console.log('Aberto so nesta maquina. Ctrl+C para parar.\n');
  else console.log('Ctrl+C para parar.\n');
});
