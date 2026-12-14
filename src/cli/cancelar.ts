import { config, prestador, urlWs, type Ambiente } from '../config.js';
import { montarCancelarNfseEnvio } from '../xml/consultar-cancelar.js';
import { assinarXml, verificarAssinatura } from '../assinatura/assinar.js';
import { avisarValidade, carregarPfx } from '../assinatura/certificado.js';
import { enviarSoap, montarEnvelope } from '../soap/cliente.js';
import { descreverResultado, interpretarResposta } from '../soap/resposta.js';
import { salvar } from '../saida.js';
import { obterCredenciais } from '../credenciais.js';

/** uso: npm run cancelar -- --nfse 123 [--motivo 1] [--dry-run] [--producao] */
async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const valor = (nome: string): string | undefined => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const numeroNfse = Number(valor('nfse'));
  if (!Number.isInteger(numeroNfse) || numeroNfse <= 0) {
    throw new Error('informe --nfse <numero da NFS-e a cancelar>');
  }
  const codigoCancelamento = Number(valor('motivo') ?? 1);
  const simulacao = args.includes('--dry-run');
  const ambiente: Ambiente = args.includes('--producao')
    ? 'producao'
    : args.includes('--homologacao')
      ? 'homologacao'
      : config.NFSE_AMBIENTE;

  const dados = prestador();
  const { xml, id } = montarCancelarNfseEnvio(
    { numeroNfse, codigoMunicipio: dados.codigoMunicipio, codigoCancelamento },
    dados,
  );

  const certificado = carregarPfx(config.CERT_PFX_CAMINHO, config.CERT_PFX_SENHA);
  avisarValidade(certificado);

  const assinado = assinarXml(xml, {
    elementoReferenciado: 'InfPedidoCancelamento',
    elementoPai: 'Pedido',
    certificado,
    modoC14n: config.ASSINATURA_C14N,
  });
  if (!verificarAssinatura(assinado, certificado)) {
    throw new Error('Assinatura do pedido de cancelamento nao fecha localmente.');
  }

  console.log(`Pedido:   ${salvar(`cancelamento-${id}-assinado.xml`, assinado)}`);

  if (simulacao) {
    console.log('Dry-run concluido — nada foi enviado.');
    return;
  }

  const { usuario, senha } = await obterCredenciais(args.includes('--perguntar'));
  const envelope = montarEnvelope('cancelarNfse', assinado, usuario, senha);

  const resposta = await enviarSoap(
    urlWs(ambiente),
    'cancelarNfse',
    envelope,
    config.HTTP_TIMEOUT_MS,
  );
  console.log(`HTTP ${resposta.status}`);
  console.log(`Resposta: ${salvar(`cancelamento-${id}-resposta.xml`, resposta.xml)}`);
  console.log(`\n${descreverResultado(interpretarResposta(resposta.xml))}`);
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
