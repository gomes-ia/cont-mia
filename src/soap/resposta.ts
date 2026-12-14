import { XMLParser } from 'fast-xml-parser';

const leitor = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

export interface MensagemAbrasf {
  codigo?: string;
  mensagem?: string;
  correcao?: string;
}

export interface NfseEmitida {
  numero?: string;
  codigoVerificacao?: string;
  dataEmissao?: string;
  valorServicos?: string;
  valorIss?: string;
}

export interface ResultadoAbrasf {
  ok: boolean;
  /** SOAP Fault (erro de infraestrutura, autenticacao, etc.) */
  falhaSoap?: string;
  erros: MensagemAbrasf[];
  nfse?: NfseEmitida;
  bruto: unknown;
}

function comoLista<T>(valor: T | T[] | undefined): T[] {
  if (valor === undefined || valor === null) return [];
  return Array.isArray(valor) ? valor : [valor];
}

/** Varre a arvore procurando a primeira chave com esse nome, em qualquer nivel. */
function procurar(no: unknown, chave: string): unknown {
  if (no === null || typeof no !== 'object') return undefined;
  const objeto = no as Record<string, unknown>;
  if (chave in objeto) return objeto[chave];
  for (const valor of Object.values(objeto)) {
    if (Array.isArray(valor)) {
      for (const item of valor) {
        const achado = procurar(item, chave);
        if (achado !== undefined) return achado;
      }
    } else if (typeof valor === 'object') {
      const achado = procurar(valor, chave);
      if (achado !== undefined) return achado;
    }
  }
  return undefined;
}

export function interpretarResposta(xml: string): ResultadoAbrasf {
  // O JBoss da prefeitura devolve pagina HTML de erro quando a aplicacao esta
  // em redeploy (visto na pratica: HTTP 404 com "JBoss Web ... Error report").
  // Sem isso, o parser tentaria achar ABRASF dentro de HTML e diria "resposta
  // sem mensagens reconheciveis", escondendo o motivo real.
  if (/^\s*<(?:!doctype\s+)?html/i.test(xml)) {
    return {
      ok: false,
      falhaSoap:
        'o servidor devolveu uma pagina HTML de erro em vez de SOAP — aplicacao ' +
        'indisponivel ou em redeploy do lado da prefeitura. Tente novamente em alguns minutos.',
      erros: [],
      bruto: xml,
    };
  }

  const arvore = leitor.parse(xml) as unknown;

  const fault = procurar(arvore, 'Fault');
  if (fault !== undefined) {
    const texto =
      (procurar(fault, 'faultstring') as string | undefined) ??
      (procurar(fault, 'Text') as string | undefined) ??
      JSON.stringify(fault);
    return { ok: false, falhaSoap: String(texto), erros: [], bruto: arvore };
  }

  const lista = procurar(arvore, 'ListaMensagemRetorno');
  const mensagens = comoLista(
    (procurar(lista, 'MensagemRetorno') ?? undefined) as
      | Record<string, string>
      | Record<string, string>[]
      | undefined,
  );
  const erros: MensagemAbrasf[] = mensagens.map((m) => ({
    codigo: m.Codigo,
    mensagem: m.Mensagem,
    correcao: m.Correcao,
  }));

  const inf = procurar(arvore, 'InfNfse') as Record<string, string> | undefined;
  const nfse: NfseEmitida | undefined = inf
    ? {
        numero: inf.Numero,
        codigoVerificacao: inf.CodigoVerificacao,
        dataEmissao: inf.DataEmissao,
        valorServicos: procurar(inf, 'ValorServicos') as string | undefined,
        valorIss: procurar(inf, 'ValorIss') as string | undefined,
      }
    : undefined;

  return { ok: erros.length === 0 && nfse !== undefined, erros, nfse, bruto: arvore };
}

export function descreverResultado(resultado: ResultadoAbrasf): string {
  if (resultado.falhaSoap) return `SOAP Fault: ${resultado.falhaSoap}`;
  if (resultado.erros.length > 0) {
    return resultado.erros
      .map(
        (e) =>
          `[${e.codigo ?? '???'}] ${e.mensagem ?? ''}${e.correcao ? ` | correcao: ${e.correcao}` : ''}`,
      )
      .join('\n');
  }
  if (resultado.nfse) {
    const n = resultado.nfse;
    return `NFS-e ${n.numero} emitida (codigo de verificacao ${n.codigoVerificacao}, emissao ${n.dataEmissao})`;
  }
  return 'Resposta sem mensagens de erro e sem NFS-e — inspecione o XML salvo em saida/.';
}
