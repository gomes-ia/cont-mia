import { readFileSync } from 'node:fs';
import { config, prestador, urlWs, type Ambiente } from '../config.js';
import { validarNota } from '../dominio.js';
import { montarGerarNfseEnvio } from '../xml/gerar-nfse.js';
import { assinarXml, verificarAssinatura } from '../assinatura/assinar.js';
import { avisarValidade, carregarPfx } from '../assinatura/certificado.js';
import { enviarSoap, montarEnvelope } from '../soap/cliente.js';
import { descreverResultado, interpretarResposta } from '../soap/resposta.js';
import { salvar } from '../saida.js';
import { diagnosticar, ehFalhaDeRede } from '../rede.js';
import { obterCredenciais } from '../credenciais.js';

interface Opcoes {
  arquivo: string;
  simulacao: boolean;
  ambiente: Ambiente;
  semAssinatura: boolean;
  perguntar: boolean;
}

function argumentos(): Opcoes {
  const args = process.argv.slice(2);
  const arquivo = args.find((a) => !a.startsWith('--')) ?? 'notas/exemplo.json';
  const ambiente: Ambiente = args.includes('--producao')
    ? 'producao'
    : args.includes('--homologacao')
      ? 'homologacao'
      : config.NFSE_AMBIENTE;
  return {
    arquivo,
    simulacao: args.includes('--dry-run'),
    ambiente,
    semAssinatura: args.includes('--sem-assinatura'),
    perguntar: args.includes('--perguntar'),
  };
}

/** Nunca gravar a senha em texto claro na copia de auditoria. */
function mascararSenha(envelope: string, senha: string): string {
  if (senha.length === 0) return envelope;
  return envelope.split(senha).join('***');
}

async function principal(): Promise<void> {
  const { arquivo, simulacao, ambiente, semAssinatura, perguntar } = argumentos();

  console.log(`Nota:      ${arquivo}`);
  console.log(`Ambiente:  ${ambiente}${simulacao ? ' (dry-run, nada sera enviado)' : ''}`);

  const nota = validarNota(JSON.parse(readFileSync(arquivo, 'utf8')));
  const dadosPrestador = prestador();

  const { xml, id } = montarGerarNfseEnvio(nota, dadosPrestador);
  console.log(`RPS:       numero ${nota.rps.numero} serie ${nota.rps.serie} (Id ${id})`);
  console.log(`Valor:     R$ ${nota.servico.valorServicos.toFixed(2)}`);

  // O XSD do ISSWeb declara a Signature como minOccurs="0": o schema aceita RPS
  // sem assinatura. Se o municipio exigir, o proprio servidor rejeita — e ai a
  // resposta diz qual e o requisito.
  let documento: string;
  if (semAssinatura) {
    documento = xml;
    console.log('Assinatura: DESATIVADA (--sem-assinatura). Permitido pelo XSD; o');
    console.log('            servidor decide se aceita.');
  } else {
    const certificado = carregarPfx(config.CERT_PFX_CAMINHO, config.CERT_PFX_SENHA);
    avisarValidade(certificado);
    console.log(`Cert:      ${certificado.titular}`);
    console.log(`           valido ate ${certificado.validoAte.toLocaleDateString('pt-BR')}`);

    documento = assinarXml(xml, {
      elementoReferenciado: 'InfDeclaracaoPrestacaoServico',
      elementoPai: 'Rps',
      certificado,
      modoC14n: config.ASSINATURA_C14N,
    });

    const assinaturaOk = verificarAssinatura(documento, certificado);
    console.log(
      `Assinatura: ${assinaturaOk ? 'valida localmente' : 'INVALIDA — nao envie'} (C14N ${config.ASSINATURA_C14N})`,
    );
    if (!assinaturaOk) {
      salvar(`rps-${id}-assinatura-invalida.xml`, documento);
      throw new Error('A assinatura nao fecha localmente. Corrija antes de transmitir.');
    }
  }

  // Em dry-run nao faz sentido pedir senha: nada sera transmitido.
  const { usuario, senha } = simulacao
    ? { usuario: '', senha: '' }
    : await obterCredenciais(perguntar);

  const envelope = montarEnvelope('gerarNfse', documento, usuario, senha);

  const rotulo = semAssinatura ? 'sem-assinatura' : 'assinado';
  console.log(`XML:       ${salvar(`rps-${id}-${rotulo}.xml`, documento)}`);
  console.log(
    `Envelope:  ${salvar(`rps-${id}-envelope.xml`, mascararSenha(envelope, senha))}`,
  );

  if (simulacao) {
    console.log('\nDry-run concluido. Confira os arquivos em saida/ antes de transmitir.');
    return;
  }


  const url = urlWs(ambiente);
  console.log(`\nEnviando para ${url} ...`);

  let resposta;
  try {
    resposta = await enviarSoap(url, 'gerarNfse', envelope, config.HTTP_TIMEOUT_MS);
  } catch (erro) {
    // Emissao NAO e idempotente: nao existe retentativa automatica aqui. Se a
    // requisicao chegou e a resposta se perdeu, repetir geraria nota duplicada.
    if (ehFalhaDeRede(erro)) {
      console.error(`\nERRO: ${diagnosticar(erro)}`);
      console.error(
        '\nNAO reenvie as cegas — a nota pode ter sido gerada mesmo sem a resposta chegar.\n' +
          `Confira primeiro se ela existe:\n` +
          `  npm run consultar -- --numero ${nota.rps.numero} --serie ${nota.rps.serie}` +
          `${ambiente === 'producao' ? ' --producao' : ''}`,
      );
      process.exitCode = 1;
      return;
    }
    throw erro;
  }

  console.log(`HTTP ${resposta.status}`);
  console.log(`Resposta:  ${salvar(`rps-${id}-resposta.xml`, resposta.xml)}`);

  const resultado = interpretarResposta(resposta.xml);
  console.log(`\n${descreverResultado(resultado)}`);
  process.exitCode = resultado.ok ? 0 : 1;
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
