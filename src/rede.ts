/** Tratamento de falhas de rede — o ISSWeb da prefeitura cai com alguma frequencia. */

interface ErroDeSistema {
  code?: string;
  message?: string;
  /** undici agrupa as tentativas (IPv6 + IPv4) num AggregateError */
  errors?: ErroDeSistema[];
  cause?: ErroDeSistema;
}

const DIAGNOSTICOS: Record<string, string> = {
  ECONNREFUSED:
    'o servidor recusou a conexao (porta fechada). Normalmente e o JBoss do ISSWeb ' +
    'reiniciando do lado da prefeitura — tente de novo em alguns minutos.',
  ETIMEDOUT: 'o servidor nao respondeu no prazo. Pode ser instabilidade ou bloqueio de rede.',
  ENOTFOUND: 'o dominio nao resolveu (DNS). Confira a URL no .env.',
  ECONNRESET: 'a conexao foi cortada no meio. Instabilidade do servidor — tente de novo.',
  EHOSTUNREACH: 'host inalcancavel. Problema de rota/rede.',
};

/**
 * Procura o codigo de erro de sistema (ECONNREFUSED, ETIMEDOUT, ...) descendo
 * por `cause` e por `errors` — o fetch do Node esconde o motivo real em
 * profundidades diferentes conforme o caso (host unico vs IPv6+IPv4).
 */
export function codigoErroRede(erro: unknown, profundidade = 0): string | undefined {
  if (erro === null || typeof erro !== 'object' || profundidade > 5) return undefined;
  const no = erro as ErroDeSistema;
  if (typeof no.code === 'string') return no.code;
  for (const aninhado of no.errors ?? []) {
    const achado = codigoErroRede(aninhado, profundidade + 1);
    if (achado !== undefined) return achado;
  }
  return codigoErroRede(no.cause, profundidade + 1);
}

export function diagnosticar(erro: unknown): string {
  const codigo = codigoErroRede(erro);
  if (codigo === undefined) return (erro as Error).message;
  const explicacao = DIAGNOSTICOS[codigo] ?? 'falha de rede.';
  return `${codigo}: ${explicacao}`;
}

export function ehFalhaDeRede(erro: unknown): boolean {
  return codigoErroRede(erro) !== undefined;
}

const espera = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Repete a operacao em falha de rede, com espera crescente.
 *
 * Use SOMENTE em operacoes idempotentes (baixar WSDL, consultar). NUNCA em
 * gerarNfse/cancelarNfse: se a requisicao chegou no servidor e a resposta se
 * perdeu, repetir emite nota duplicada.
 */
export async function comRetentativa<T>(
  operacao: () => Promise<T>,
  tentativas = 3,
  esperaBaseMs = 2000,
): Promise<T> {
  let ultimoErro: unknown;
  for (let tentativa = 1; tentativa <= tentativas; tentativa++) {
    try {
      return await operacao();
    } catch (erro) {
      ultimoErro = erro;
      if (!ehFalhaDeRede(erro) || tentativa === tentativas) break;
      const atraso = esperaBaseMs * tentativa;
      console.log(
        `  tentativa ${tentativa}/${tentativas} falhou (${codigoErroRede(erro)}), ` +
          `repetindo em ${atraso / 1000}s ...`,
      );
      await espera(atraso);
    }
  }
  throw ultimoErro;
}
