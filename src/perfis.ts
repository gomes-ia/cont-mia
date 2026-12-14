import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { cnpjValido, soDigitos } from './validacao.js';

/**
 * Perfil = uma pessoa com a sua empresa: quem emite, por qual regime, de que forma, para quais
 * clientes. Cada perfil tem a propria pasta (dados/perfis/<id>/) com perfil.json, modelos/ (os
 * clientes de sempre) e estado/ (o que ja foi emitido, numeracao de DPS, lotes). Nada e
 * compartilhado entre perfis.
 */

export const RAIZ_PERFIS = process.env.PERFIS_DIR ?? join('dados', 'perfis');

export const perfilSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,30}$/, 'use letras minusculas, numeros e hifen (2 a 30)'),
  nome: z.string().min(1).max(60),
  ordem: z.number().int().default(99),
  empresa: z.object({
    cnpj: z
      .string()
      .transform(soDigitos)
      .refine(cnpjValido, 'CNPJ invalido (confira os digitos)'),
    razaoSocial: z.string().min(1).max(150),
    nomeFantasia: z.string().max(150).optional(),
    /** simples = ME/EPP do Simples Nacional; mei = Microempreendedor Individual */
    regime: z.enum(['simples', 'mei']),
    codigoMunicipio: z.number().int(),
    municipio: z.string().min(1),
    fone: z.string().optional(),
    email: z.string().optional(),
  }),
  emissao: z.object({
    /** certificado: o app assina e envia. govbr: o app prepara, a pessoa emite no portal. */
    metodo: z.enum(['certificado', 'govbr']),
  }),
  /** servico padrao: serve de base para clientes novos e para a nota avulsa */
  servico: z.object({
    atividade: z.string().min(1),
    itemListaServico: z.string().min(1),
    descricao: z.string().min(1),
    nbs: z.string().min(1),
    codigoIndicadorOperacao: z.string().min(1),
    classificacaoTributaria: z.string().min(1),
    cst: z.string().min(1),
    /** aliquota do ISS em %, so informativa (Simples: 2 em Piratininga; MEI: 0) */
    aliquota: z.number().min(0).max(100).default(0),
    /** percentuais do IBPT, so para regime simples */
    cargaTributaria: z
      .object({ federal: z.number().min(0), estadual: z.number().min(0), municipal: z.number().min(0) })
      .optional(),
  }),
  diasParaVencer: z.number().int().min(0).max(60).default(7),
  /** pasta onde o XML das notas de producao e arquivado (ano/MES-AA); opcional */
  pastaNotas: z.string().optional(),
});

export type Perfil = z.infer<typeof perfilSchema>;

export function pastaPerfil(id: string): string {
  if (!/^[a-z0-9-]{2,30}$/.test(id)) throw new Error('perfil invalido');
  return join(RAIZ_PERFIS, id);
}
export const pastaModelos = (id: string): string => join(pastaPerfil(id), 'modelos');
export const pastaEstadoPerfil = (id: string): string => join(pastaPerfil(id), 'estado');

export function perfilPadrao(): string {
  return process.env.PERFIL ?? 'leandro';
}

export function listarPerfis(): Perfil[] {
  if (!existsSync(RAIZ_PERFIS)) return [];
  return readdirSync(RAIZ_PERFIS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(RAIZ_PERFIS, d.name, 'perfil.json')))
    .map((d) => carregarPerfil(d.name))
    .sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome));
}

export function carregarPerfil(id: string): Perfil {
  const caminho = join(pastaPerfil(id), 'perfil.json');
  if (!existsSync(caminho)) throw new Error(`perfil nao encontrado: ${id}`);
  const analise = perfilSchema.safeParse(JSON.parse(readFileSync(caminho, 'utf8')));
  if (!analise.success) {
    const problemas = analise.error.issues.map((p) => `${p.path.join('.')}: ${p.message}`).join('; ');
    throw new Error(`perfil ${id} invalido: ${problemas}`);
  }
  return analise.data;
}

export function salvarPerfil(perfil: Perfil): void {
  const valido = perfilSchema.parse(perfil);
  mkdirSync(pastaModelos(valido.id), { recursive: true });
  mkdirSync(pastaEstadoPerfil(valido.id), { recursive: true });
  writeFileSync(join(pastaPerfil(valido.id), 'perfil.json'), JSON.stringify(valido, null, 2) + '\n', 'utf8');
}

/** Cria um perfil novo; recusa id repetido e CNPJ que ja pertence a outro perfil. */
export function criarPerfil(bruto: unknown): Perfil {
  const perfil = perfilSchema.parse(bruto);
  if (existsSync(join(pastaPerfil(perfil.id), 'perfil.json'))) throw new Error('ja existe um perfil com este identificador');
  if (listarPerfis().some((p) => p.empresa.cnpj === perfil.empresa.cnpj)) {
    throw new Error('este CNPJ ja esta cadastrado em outro perfil');
  }
  salvarPerfil(perfil);
  return perfil;
}

/** Gera um id a partir de um nome: "Rayanne Gomes" -> "rayanne-gomes". */
export function idDoNome(nome: string): string {
  const base = nome
    .normalize('NFD')
    .split('')
    .filter((c) => c.charCodeAt(0) < 0x300 || c.charCodeAt(0) > 0x36f)
    .join('')
    .toLowerCase()
    .split('')
    .map((c) => ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ? c : '-'))
    .join('')
    .split('-')
    .filter((p) => p !== '')
    .join('-');
  return base.slice(0, 30);
}
