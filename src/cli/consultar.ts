import { config, prestador, urlWs, type Ambiente } from '../config.js';
import { montarConsultarNfsePorRps } from '../xml/consultar-cancelar.js';
import { enviarSoap, montarEnvelope } from '../soap/cliente.js';
import { descreverResultado, interpretarResposta } from '../soap/resposta.js';
import { salvar } from '../saida.js';
import { comRetentativa, diagnosticar } from '../rede.js';
import { obterCredenciais } from '../credenciais.js';

/** uso: npm run consultar -- --numero 1 --serie 1 [--dry-run] [--producao] */
async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const valor = (nome: string): string | undefined => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const numero = Number(valor('numero'));
  const serie = valor('serie') ?? '1';
  const tipo = Number(valor('tipo') ?? 1);
  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error('informe --numero <n> (numero do RPS emitido)');
  }

  const ambiente: Ambiente = args.includes('--producao')
    ? 'producao'
    : args.includes('--homologacao')
      ? 'homologacao'
      : config.NFSE_AMBIENTE;

  const xml = montarConsultarNfsePorRps({ numero, serie, tipo }, prestador());
  const simulacao = args.includes('--dry-run');
  console.log(`RPS:       numero ${numero} serie ${serie}`);

  if (simulacao) {
    const envelopeSimulado = montarEnvelope('consultarNfsePorRps', xml, '', '');
    console.log(
      `Envelope:  ${salvar(`consulta-rps-${numero}-envelope.xml`, envelopeSimulado)}`,
    );
    console.log('\nDry-run concluido — nada foi enviado.');
    return;
  }

  const { usuario, senha } = await obterCredenciais(args.includes('--perguntar'));
  const envelope = montarEnvelope('consultarNfsePorRps', xml, usuario, senha);
  console.log(
    `Envelope:  ${salvar(`consulta-rps-${numero}-envelope.xml`, envelope.split(senha).join('***'))}`,
  );

  // Consulta e idempotente: pode repetir sem risco de duplicar nota.
  const resposta = await comRetentativa(() =>
    enviarSoap(urlWs(ambiente), 'consultarNfsePorRps', envelope, config.HTTP_TIMEOUT_MS),
  );
  console.log(`HTTP ${resposta.status}`);
  console.log(`Resposta: ${salvar(`consulta-rps-${numero}-resposta.xml`, resposta.xml)}`);
  console.log(`\n${descreverResultado(interpretarResposta(resposta.xml))}`);
}

principal().catch((erro: unknown) => {
  console.error(`\nERRO: ${diagnosticar(erro)}`);
  process.exitCode = 1;
});
