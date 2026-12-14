import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assinarLoteNoWindows, executarEnvioNoWindows } from '../assinatura/windows.js';
import { config } from '../config.js';
import { codificarDps, corpoDeEnvio, decodificarXml, type PedidoHttp, type RespostaHttp, type Transporte } from '../api/nacional.js';

export type ResultadoAssinatura = { entrada: string; saida?: string; ok: boolean; erro?: string };
export type Assinador = (itens: Array<{ entrada: string; saida: string }>) => Promise<ResultadoAssinatura[]>;

const PASTA_TEMP = join('saida', 'envios', 'tmp');

/** Assinatura pelo certificado do Windows (token/cartao: o Windows pede o PIN). */
export function criarAssinadorWindows(thumbprint: string): Assinador {
  return async (itens) => {
    mkdirSync(PASTA_TEMP, { recursive: true });
    return assinarLoteNoWindows({
      itens,
      algoritmo: config.ASSINATURA_DPS,
      thumbprint,
      arquivoLote: join(PASTA_TEMP, `${Date.now()}-assinar.json`),
    });
  };
}

/** Envio HTTPS com o certificado de cliente do Windows. Pedido sem resposta = incerto. */
export function criarTransporteWindows(thumbprint: string): Transporte {
  return async (pedidos) => {
    mkdirSync(PASTA_TEMP, { recursive: true });
    const base = join(PASTA_TEMP, `${Date.now()}`);
    const arquivoPedidos = `${base}-pedidos.json`;
    const arquivoSaida = `${base}-respostas.jsonl`;
    writeFileSync(arquivoPedidos, JSON.stringify(pedidos), 'utf8');

    let falha: string | undefined;
    try {
      await executarEnvioNoWindows({ arquivoPedidos, arquivoSaida, thumbprint });
    } catch (erro) {
      falha = (erro as Error).message;
    }

    const linhas = existsSync(arquivoSaida)
      ? readFileSync(arquivoSaida, 'utf8')
          .split('\n')
          .filter((linha) => linha.trim() !== '')
          .map((linha) => JSON.parse(linha) as RespostaHttp & { soDanfse?: boolean })
      : [];
    const danfses = new Map(linhas.filter((x) => x.soDanfse === true).map((x) => [x.id, x.danfse]));
    const recebidas: RespostaHttp[] = linhas
      .filter((x) => x.soDanfse !== true)
      .map((x) => (danfses.get(x.id) !== undefined ? { ...x, danfse: danfses.get(x.id) as string } : x));

    return pedidos.map(
      (p): RespostaHttp =>
        recebidas.find((r) => r.id === p.id) ?? {
          id: p.id,
          erroRede: falha ?? 'sem resposta do processo de envio',
          ambiguo: p.metodo === 'POST',
        },
    );
  };
}

// ---------------------------------------------------------------------------
// Modo simulado: para testar a tela e o fluxo SEM certificado, PIN nem rede.
// Nada disto fala com a prefeitura nem com o Sistema Nacional.
// ---------------------------------------------------------------------------

export const assinadorSimulado: Assinador = async (itens) =>
  itens.map((i) => {
    writeFileSync(i.saida, readFileSync(i.entrada, 'utf8'), 'utf8');
    return { entrada: i.entrada, saida: i.saida, ok: true };
  });

export function criarTransporteSimulado(opcoes: { rejeitar?: string[]; falhaRede?: string[] } = {}): Transporte {
  let contador = 0;
  return async (pedidos) =>
    pedidos.map((p0: PedidoHttp): RespostaHttp => {
      let p = p0;
      if (p.dpsEntrada !== undefined && p.dpsSaida !== undefined) {
        // simulado: "assina" copiando o arquivo (nenhuma chave e usada)
        const xml = readFileSync(p.dpsEntrada, 'utf8');
        writeFileSync(p.dpsSaida, xml, 'utf8');
        p = { ...p, corpo: corpoDeEnvio(xml) };
      }
      if (opcoes.falhaRede?.includes(p.id) === true) return { id: p.id, erroRede: 'tempo esgotado (simulado)', ambiguo: p.metodo === 'POST' };
      if (opcoes.rejeitar?.includes(p.id) === true) {
        return {
          id: p.id,
          status: 400,
          tipo: 'application/json',
          corpo: JSON.stringify({ erros: [{ codigo: 'E0039', descricao: 'Municipio emissor nao parametrizado (simulado)' }] }),
        };
      }
      if (p.metodo !== 'POST') return { id: p.id, status: 404, corpo: '' };

      contador += 1;
      const dps = decodificarXml((JSON.parse(p.corpo ?? '{}') as { dpsXmlGZipB64: string }).dpsXmlGZipB64);
      const ini = dps.indexOf('Id="DPS') + 4;
      const idDps = dps.slice(ini, dps.indexOf('"', ini));
      const chave = `SIM${String(contador).padStart(47, '0')}`;
      const nfse = `<NFSe versao="1.02" xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><nNFSe>${contador}</nNFSe><ambGer>2</ambGer>${dps}</infNFSe></NFSe>`;
      return {
        id: p.id,
        status: 201,
        tipo: 'application/json',
        corpo: JSON.stringify({
          tipoAmbiente: 2,
          idDps,
          chaveAcesso: chave,
          nfseXmlGZipB64: codificarDps(nfse),
        }),
      };
    });
}
