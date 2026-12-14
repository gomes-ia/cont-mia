import { mkdirSync, writeFileSync } from 'node:fs';
import { config, urlWs, type Ambiente } from '../config.js';
import { comRetentativa, diagnosticar } from '../rede.js';

/**
 * Baixa o WSDL do ambiente escolhido para wsdl/. Serve de referencia (o XSD
 * ABRASF vem embutido nele) e de teste de conectividade.
 *
 * uso: npm run baixar-wsdl -- [--producao|--homologacao]
 */
async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const ambiente: Ambiente = args.includes('--producao')
    ? 'producao'
    : args.includes('--homologacao')
      ? 'homologacao'
      : config.NFSE_AMBIENTE;

  const url = `${urlWs(ambiente)}?wsdl`;
  console.log(`Baixando ${url} ...`);

  // Baixar WSDL e idempotente: pode repetir sem risco.
  const resposta = await comRetentativa(() =>
    fetch(url, { signal: AbortSignal.timeout(config.HTTP_TIMEOUT_MS) }),
  );

  if (!resposta.ok) {
    throw new Error(`HTTP ${resposta.status} — endpoint respondeu, mas nao entregou o WSDL.`);
  }

  const wsdl = await resposta.text();
  mkdirSync('wsdl', { recursive: true });
  const caminho = `wsdl/IssWebWS-${ambiente}.wsdl`;
  writeFileSync(caminho, wsdl, 'utf8');

  const operacoes = [...wsdl.matchAll(/<wsdl:operation name="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((valor, indice, lista) => lista.indexOf(valor) === indice);

  console.log(`Salvo em ${caminho} (${wsdl.length} bytes)`);
  console.log(`Operacoes: ${operacoes.join(', ')}`);
}

principal().catch((erro: unknown) => {
  console.error(`\nERRO: ${diagnosticar(erro)}`);
  process.exitCode = 1;
});
