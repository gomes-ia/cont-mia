import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { enderecoSchema, validarNota, type Nota } from './dominio.js';
import { pastaModelos, perfilPadrao } from './perfis.js';

const ARQUIVO_ESTADO = join('estado', 'numeracao.json');

/**
 * Modelo = uma nota recorrente (mesmo cliente, mesmo servico, todo mes).
 * O que muda de um mes para o outro sai dos marcadores {mes} {mesNome} {ano}.
 */
export const modeloSchema = z.object({
  id: z.string().min(1),
  descricao: z.string().min(1),
  ativo: z.boolean().default(true),

  tomador: z.object({
    cpfCnpj: z.string(),
    razaoSocial: z.string().min(1),
    inscricaoMunicipal: z.string().optional(),
    endereco: enderecoSchema.optional(),
    contato: z.object({ telefone: z.string().optional(), email: z.string().optional() }).optional(),
  }),

  servico: z.object({
    /** codigo de atividade do cadastro municipal, ex "170201" */
    atividade: z.string().min(1),
    itemListaServico: z.string().min(1),
    /** em porcentagem, como aparece no portal: 2 = 2% */
    aliquota: z.number().min(0).max(100),
    issRetido: z.boolean().default(false),
    responsavelRetencao: z.union([z.literal(1), z.literal(2)]).default(1),
    codigoMunicipio: z.number().int(),
    unidade: z.string().default('UN'),
    quantidade: z.number().positive().default(1),
    valorUnitario: z.number().positive(),
    /** aceita {mes} {mesNome} {ano} */
    discriminacao: z.string().min(1),
  }),

  nacional: z
    .object({
      nbs: z.string().optional(),
      codigoIndicadorOperacao: z.string().optional(),
      classificacaoTributaria: z.string().optional(),
      cst: z.string().optional(),
    })
    .optional(),

  /** Percentuais do IBPT da sua atividade (170201): nov/dez 2026 = 3,99 federal, 2,17 municipal */
  cargaTributaria: z
    .object({
      federal: z.number().min(0).max(100),
      estadual: z.number().min(0).max(100),
      municipal: z.number().min(0).max(100),
    })
    .optional(),

  cobranca: z
    .object({
      /** dias entre a emissao e o vencimento do boleto (nov/26: 16/11 -> 23/11 = 7; out/26 = 6) */
      diasParaVencer: z.number().int().min(0).max(60).default(7),
      observacao: z.string().optional(),
    })
    .optional(),
});

export type Modelo = z.infer<typeof modeloSchema>;

const MESES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

/** Todos os modelos (clientes recorrentes) do perfil, ativos ou nao. */
export function carregarTodosModelos(perfilId: string = perfilPadrao()): Modelo[] {
  const pasta = pastaModelos(perfilId);
  if (!existsSync(pasta)) return [];
  return readdirSync(pasta)
    .filter((a) => a.endsWith('.json'))
    .map((arquivo) => {
      const analise = modeloSchema.safeParse(JSON.parse(readFileSync(join(pasta, arquivo), 'utf8')));
      if (!analise.success) {
        const problemas = analise.error.issues.map((p) => `    ${p.path.join('.')}: ${p.message}`).join('\n');
        throw new Error(`Modelo invalido em ${arquivo}:\n${problemas}`);
      }
      return analise.data;
    });
}

/** Modelos ativos do perfil, na ordem de cadastro (ordem alfabetica do arquivo). */
export function carregarModelos(perfilId: string = perfilPadrao()): Modelo[] {
  return carregarTodosModelos(perfilId).filter((m) => m.ativo);
}

export function salvarModelo(perfilId: string, modelo: Modelo): void {
  const valido = modeloSchema.parse(modelo);
  if (!/^[a-z0-9-]{2,40}$/.test(valido.id)) throw new Error('identificador do cliente invalido');
  const pasta = pastaModelos(perfilId);
  mkdirSync(pasta, { recursive: true });
  writeFileSync(join(pasta, `${valido.id}.json`), JSON.stringify(valido, null, 2) + '\n', 'utf8');
}

/** Remove o cliente do cadastro. As notas ja emitidas ficam no historico. */
export function removerModelo(perfilId: string, id: string): void {
  if (!/^[a-z0-9-]{2,40}$/.test(id)) throw new Error('identificador do cliente invalido');
  const arquivo = join(pastaModelos(perfilId), `${id}.json`);
  if (existsSync(arquivo)) unlinkSync(arquivo);
}

/** Competencia no formato AAAA-MM. */
export function partesCompetencia(competencia: string): { ano: number; mes: number } {
  const [ano, mes] = competencia.split('-').map(Number);
  if (!ano || !mes || mes < 1 || mes > 12) {
    throw new Error(`Competencia invalida: "${competencia}" (use AAAA-MM)`);
  }
  return { ano, mes };
}

function expandir(texto: string, competencia: string): string {
  const { ano, mes } = partesCompetencia(competencia);
  return texto
    .replaceAll('{mes}', String(mes).padStart(2, '0'))
    .replaceAll('{mesNome}', MESES[mes - 1] ?? '')
    .replaceAll('{ano}', String(ano));
}

/** Ultimo dia do mes, para usar como data de emissao/competencia. */
function ultimoDia(competencia: string): string {
  const { ano, mes } = partesCompetencia(competencia);
  const dia = new Date(ano, mes, 0).getDate();
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

/**
 * Data de competencia da nota. Usa o ultimo dia do mes de referencia, mas nunca
 * depois da emissao: no padrao nacional a competencia nao pode ser posterior a
 * data de emissao (as notas de nov/2026 sairam com competencia = emissao).
 * Ex.: emitindo em 14/12 para 2026-12 => 14/12; emitindo em set para 2026-08 => 31/08.
 */
export function competenciaDaNota(competencia: string, dataEmissao: string): string {
  const fimDoMes = ultimoDia(competencia);
  return fimDoMes <= dataEmissao ? fimDoMes : dataEmissao;
}

/** Soma dias a uma data AAAA-MM-DD (em UTC, sem surpresa de fuso/horario de verao). */
export function somarDias(iso: string, dias: number): string {
  const [ano, mes, dia] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, dia + dias)).toISOString().slice(0, 10);
}

export function arredondar(valor: number): number {
  return Math.round(valor * 100) / 100;
}

export interface NotaGerada {
  modelo: Modelo;
  nota: Nota;
  valorServicos: number;
  valorIss: number;
  valorLiquido: number;
  vencimento: string;
}

/**
 * Transforma modelo + competencia + numero de RPS numa nota pronta.
 * `dataEmissao` default = hoje; competencia = ultimo dia do mes de referencia.
 */
export function gerarNota(
  modelo: Modelo,
  competencia: string,
  numeroRps: number,
  dataEmissao: string,
): NotaGerada {
  const s = modelo.servico;
  const valorServicos = arredondar(s.quantidade * s.valorUnitario);
  const valorIss = arredondar(valorServicos * (s.aliquota / 100));

  // Passa pelo mesmo validador da nota manual: erro de cadastro do modelo
  // (CNPJ incompleto, e-mail invalido) aparece agora, nao na transmissao.
  const nota: Nota = validarNota({
    rps: { numero: numeroRps, serie: '1', tipo: 1 },
    dataEmissao,
    competencia: competenciaDaNota(competencia, dataEmissao),
    servico: {
      valorServicos,
      aliquota: s.aliquota / 100,
      valorIss,
      issRetido: s.issRetido ? 1 : 2,
      responsavelRetencao: s.issRetido ? s.responsavelRetencao : undefined,
      itemListaServico: s.itemListaServico,
      codigoTributacaoMunicipio: s.atividade,
      discriminacao: expandir(s.discriminacao, competencia),
      codigoMunicipio: s.codigoMunicipio,
      exigibilidadeISS: 1,
    },
    tomador: modelo.tomador,
    optanteSimplesNacional: 1,
    incentivoFiscal: 2,
    nacional:
      modelo.nacional === undefined
        ? undefined
        : {
            ...modelo.nacional,
            valorAproximadoTributos:
              modelo.cargaTributaria === undefined
                ? undefined
                : {
                    federal: arredondar((valorServicos * modelo.cargaTributaria.federal) / 100),
                    estadual: arredondar((valorServicos * modelo.cargaTributaria.estadual) / 100),
                    municipal: arredondar((valorServicos * modelo.cargaTributaria.municipal) / 100),
                  },
          },
  });

  const vencimento = somarDias(dataEmissao, modelo.cobranca?.diasParaVencer ?? 7);

  return {
    modelo,
    nota,
    valorServicos,
    valorIss,
    valorLiquido: arredondar(s.issRetido ? valorServicos - valorIss : valorServicos),
    vencimento,
  };
}

// ---------------------------------------------------------------------------
// Numeracao de RPS: sequencial proprio, persistido. Sem isso, duas execucoes
// gerariam o mesmo numero e o ISSWeb acusaria duplicidade.
// ---------------------------------------------------------------------------

interface Estado {
  proximoRps: number;
  emitidos: Record<string, { rps: number; em: string }>;
}

export function lerEstado(): Estado {
  if (!existsSync(ARQUIVO_ESTADO)) return { proximoRps: 1, emitidos: {} };
  return JSON.parse(readFileSync(ARQUIVO_ESTADO, 'utf8')) as Estado;
}

export function salvarEstado(estado: Estado): void {
  mkdirSync('estado', { recursive: true });
  writeFileSync(ARQUIVO_ESTADO, JSON.stringify(estado, null, 2), 'utf8');
}

export function chaveEmissao(competencia: string, idModelo: string): string {
  return `${competencia}:${idModelo}`;
}
