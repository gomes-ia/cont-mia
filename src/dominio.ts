import { z } from 'zod';

/**
 * Modelo de entrada da nota (o JSON que voce escreve).
 * Os nomes/limites seguem o XSD ABRASF 2.01 embutido no WSDL do ISSWeb.
 */

const data = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'use o formato AAAA-MM-DD');

const dinheiro = z.number().nonnegative();

const cpfCnpj = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((v) => v.length === 11 || v.length === 14, 'CPF (11) ou CNPJ (14) digitos');

export const enderecoSchema = z.object({
  endereco: z.string().max(125).optional(),
  numero: z.string().max(10).optional(),
  complemento: z.string().max(60).optional(),
  bairro: z.string().max(60).optional(),
  codigoMunicipio: z.number().int().optional(),
  uf: z.string().length(2).optional(),
  cep: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => v.length === 8, 'CEP deve ter 8 digitos')
    .optional(),
});

export const notaSchema = z.object({
  rps: z.object({
    numero: z.number().int().positive(),
    serie: z.string().min(1).max(5),
    /** 1=RPS, 2=Nota Fiscal Conjugada, 3=Cupom */
    tipo: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  }),
  dataEmissao: data,
  competencia: data,

  servico: z.object({
    valorServicos: dinheiro.refine((v) => v > 0, 'valorServicos deve ser maior que zero'),
    valorDeducoes: dinheiro.optional(),
    descontoIncondicionado: dinheiro.optional(),
    descontoCondicionado: dinheiro.optional(),
    valorPis: dinheiro.optional(),
    valorCofins: dinheiro.optional(),
    valorInss: dinheiro.optional(),
    valorIr: dinheiro.optional(),
    valorCsll: dinheiro.optional(),
    outrasRetencoes: dinheiro.optional(),
    /**
     * Aliquota em fracao decimal (0.02 = 2%). Optante do Simples normalmente
     * NAO informa - quem calcula o ISS e o municipio e voce recolhe no DAS.
     * Confirme na homologacao antes de preencher.
     */
    aliquota: z.number().min(0).max(1).optional(),
    valorIss: dinheiro.optional(),
    /** 1=Sim (tomador retem), 2=Nao */
    issRetido: z.union([z.literal(1), z.literal(2)]).default(2),
    responsavelRetencao: z.union([z.literal(1), z.literal(2)]).optional(),
    /** Item da lista da LC 116/2003, ex: "01.07" */
    itemListaServico: z.string().min(1).max(5),
    codigoCnae: z.number().int().optional(),
    /** Codigo de tributacao do municipio (pergunte ao Setor de Tributos) */
    codigoTributacaoMunicipio: z.string().max(20).optional(),
    discriminacao: z.string().min(1).max(2000),
    /** Municipio de prestacao do servico (IBGE). Piratininga = 3539400 */
    codigoMunicipio: z.number().int(),
    /** 1=Exigivel, 2=Nao incidencia, 3=Isencao, 4=Exportacao, 5=Imunidade, 6=Susp. judicial, 7=Susp. adm. */
    exigibilidadeISS: z.number().int().min(1).max(7).default(1),
    municipioIncidencia: z.number().int().optional(),
    numeroProcesso: z.string().max(30).optional(),
  }),

  tomador: z.object({
    cpfCnpj: cpfCnpj.optional(),
    inscricaoMunicipal: z.string().max(15).optional(),
    razaoSocial: z.string().min(1).max(150),
    endereco: enderecoSchema.optional(),
    contato: z
      .object({
        telefone: z.string().max(20).optional(),
        email: z.string().email().max(80).optional(),
      })
      .optional(),
  }),

  /** 1=Sim, 2=Nao. Sua empresa e ME do Simples => 1 */
  optanteSimplesNacional: z.union([z.literal(1), z.literal(2)]).default(1),
  /** 1=Sim, 2=Nao */
  incentivoFiscal: z.union([z.literal(1), z.literal(2)]).default(2),
  /** 1=Microempresa municipal, 2=Estimativa, 3=Soc. profissionais, 4=Cooperativa, 5=MEI, 6=ME/EPP do Simples */
  regimeEspecialTributacao: z.number().int().min(1).max(6).optional(),

  /**
   * Campos do layout NACIONAL (DPS v1.01) que o ABRASF 2.01 legado nao carrega.
   * Ficam guardados no JSON para (a) conferencia contra a tela do ISSWeb e
   * (b) a futura migracao para o padrao nacional. Ver docs/campos.md.
   */
  nacional: z
    .object({
      /** cNBS — ex: "118064000" */
      nbs: z.string().max(20).optional(),
      /** cIndOp — ex: "100301" */
      codigoIndicadorOperacao: z.string().max(20).optional(),
      /** cClassTrib — ex: "000001" */
      classificacaoTributaria: z.string().max(20).optional(),
      /** CST — ex: "000" */
      cst: z.string().max(5).optional(),
      /** Valor aproximado dos tributos (Lei 12.741), em R$: vTotTribFed/Est/Mun do DPS */
      valorAproximadoTributos: z
        .object({
          federal: z.number().min(0),
          estadual: z.number().min(0),
          municipal: z.number().min(0),
        })
        .optional(),
    })
    .optional(),
});

export type Nota = z.infer<typeof notaSchema>;
export type Endereco = z.infer<typeof enderecoSchema>;

export function validarNota(bruto: unknown): Nota {
  const analise = notaSchema.safeParse(bruto);
  if (!analise.success) {
    const linhas = analise.error.issues.map(
      (p) => `  ${p.path.join('.') || '(raiz)'}: ${p.message}`,
    );
    throw new Error(`Nota invalida:\n${linhas.join('\n')}`);
  }
  return analise.data;
}
