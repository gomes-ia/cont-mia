import 'dotenv/config';
import { z } from 'zod';

const esquema = z.object({
  NFSE_AMBIENTE: z.enum(['homologacao', 'producao']).default('homologacao'),
  NFSE_WS_URL_HOMOLOGACAO: z
    .string()
    .url()
    .default('http://fi1.fiorilli.com.br:5663/IssWeb-ejb/IssWebWS/IssWebWS'),
  NFSE_WS_URL_PRODUCAO: z
    .string()
    .url()
    .default(
      'http://servicosonline.piratininga.sp.gov.br:8080/IssWeb-ejb/IssWebWS/IssWebWS',
    ),
  NFSE_WS_USUARIO: z.string().min(1).optional(),
  NFSE_WS_SENHA: z.string().min(1).optional(),
  CERT_PFX_CAMINHO: z.string().default('certs/certificado.pfx'),
  CERT_PFX_SENHA: z.string().default(''),
  PRESTADOR_CNPJ: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => v === '' || v.length === 14, 'PRESTADOR_CNPJ deve ter 14 digitos')
    .optional(),
  PRESTADOR_INSCRICAO_MUNICIPAL: z.string().optional(),
  PRESTADOR_CODIGO_MUNICIPIO: z.coerce.number().int().default(3539400),
  PRESTADOR_FONE: z.string().optional(),
  PRESTADOR_EMAIL: z.string().optional(),
  /** Serie do DPS do SEU sistema. O portal usa 70000; nao reutilizar. */
  DPS_SERIE: z.string().regex(/^([0-9]{1,4}|[0-8][0-9]{4})$/, 'serie de 1 a 4 digitos, ou 5 ate 89999').default('1'),
  /**
   * Enderecos da API do Sistema Nacional (Sefin Nacional). Segundo a pagina oficial de links, o treino fica
   * sob /API/ e a producao nao. Se o diagnostico (npm run api-teste) mostrar outro caminho, ajuste aqui.
   */
  NFSE_API_TREINO: z.string().url().default('https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional'),
  // o treino nao tem o servico de DANFSe (404 em tudo); vazio = nem tenta
  NFSE_DANFSE_TREINO: z.string().default(''),
  NFSE_DANFSE_PRODUCAO: z.string().url().default('https://adn.nfse.gov.br/danfse'),
  // producao: o endereco /v2 e o do leiaute DPS 1.02 (o antigo /SefinNacional so aceita 1.01 e rejeita com E1235)
  NFSE_API_PRODUCAO: z.string().url().default('https://sefin.nfse.gov.br/v2'),
  /** Pasta onde o XML das notas de PRODUCAO e arquivado (ano/MES-AA). Vazio = so saida/. */
  PASTA_NOTAS: z.string().optional(),
  ASSINATURA_C14N: z.enum(['inclusiva', 'exclusiva']).default('inclusiva'),
  /** Algoritmo da assinatura do DPS (padrao nacional). As fontes divergem entre SHA-1 e SHA-256: confirmar no treino. */
  ASSINATURA_DPS: z.enum(['sha256', 'sha1']).default('sha256'),
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
});

// Variavel vazia no .env (`NFSE_WS_USUARIO=`) conta como ausente, e nao como
// string vazia — assim os defaults e os .optional() funcionam como esperado.
const ambienteLimpo = Object.fromEntries(
  Object.entries(process.env).filter(([, valor]) => valor !== undefined && valor.trim() !== ''),
);

const analise = esquema.safeParse(ambienteLimpo);
if (!analise.success) {
  console.error('Erro no .env:');
  for (const problema of analise.error.issues) {
    console.error(`  ${problema.path.join('.')}: ${problema.message}`);
  }
  process.exit(1);
}

export const config = analise.data;

export type Ambiente = 'homologacao' | 'producao';

export function urlWs(ambiente: Ambiente = config.NFSE_AMBIENTE): string {
  return ambiente === 'producao'
    ? config.NFSE_WS_URL_PRODUCAO
    : config.NFSE_WS_URL_HOMOLOGACAO;
}

/** Dados do prestador, exigidos na hora de emitir (nao no boot). */
export function prestador(): {
  cnpj: string;
  inscricaoMunicipal: string;
  codigoMunicipio: number;
} {
  const faltando: string[] = [];
  if (!config.PRESTADOR_CNPJ) faltando.push('PRESTADOR_CNPJ');
  if (!config.PRESTADOR_INSCRICAO_MUNICIPAL) faltando.push('PRESTADOR_INSCRICAO_MUNICIPAL');
  if (faltando.length > 0) {
    throw new Error(
      `Preencha no .env: ${faltando.join(', ')} (a inscricao municipal e a do seu CNPJ em Piratininga)`,
    );
  }
  return {
    cnpj: config.PRESTADOR_CNPJ!,
    inscricaoMunicipal: config.PRESTADOR_INSCRICAO_MUNICIPAL!,
    codigoMunicipio: config.PRESTADOR_CODIGO_MUNICIPIO,
  };
}

/** Dados do prestador no padrao nacional (nao exige inscricao municipal). */
export function prestadorNacional(): {
  cnpj: string;
  codigoMunicipio: number;
  fone: string | undefined;
  email: string | undefined;
} {
  if (!config.PRESTADOR_CNPJ) throw new Error('Preencha PRESTADOR_CNPJ no .env');
  return {
    cnpj: config.PRESTADOR_CNPJ,
    codigoMunicipio: config.PRESTADOR_CODIGO_MUNICIPIO,
    fone: config.PRESTADOR_FONE?.replace(/[^0-9]/g, '') || undefined,
    email: config.PRESTADOR_EMAIL || undefined,
  };
}
