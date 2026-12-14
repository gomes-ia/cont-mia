import { config, prestador, urlWs, type Ambiente } from '../config.js';
import { montarConsultarNfsePorRps } from '../xml/consultar-cancelar.js';
import { enviarSoap, montarEnvelope } from '../soap/cliente.js';
import { interpretarResposta } from '../soap/resposta.js';
import { salvar } from '../saida.js';
import { comRetentativa, diagnosticar } from '../rede.js';
import { obterCredenciais } from '../credenciais.js';

/**
 * Descobre se as suas credenciais do ISSWeb valem no webservice — SEM emitir nada.
 *
 * Usa consultarNfsePorRps (somente leitura) com um numero de RPS que nao deve
 * existir. O que interessa nao e o resultado da consulta, e sim se o servidor
 * aceitou a autenticacao antes de responder.
 *
 * uso: npm run testar-acesso -- [--producao|--homologacao]
 */

/**
 * L84 e o codigo que o ISSWeb de Piratininga devolve para credencial invalida
 * (verificado contra o servidor de producao: "L84 Usuario ou Senha invalido").
 * Os demais padroes cobrem variacoes de mensagem.
 */
const PADROES_CREDENCIAL =
  /\bL84\b|senha|usu[aá]rio|login|autentic|credencia|acesso negado|n[aã]o autorizado|unauthor|permiss/i;

async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const ambiente: Ambiente = args.includes('--homologacao')
    ? 'homologacao'
    : args.includes('--producao')
      ? 'producao'
      : 'producao'; // o teste faz sentido contra o ambiente real do municipio

  const url = urlWs(ambiente);
  const dados = prestador();
  console.log(`Ambiente:  ${ambiente}`);
  console.log(`Endpoint:  ${url}`);
  console.log(`Prestador: CNPJ ${dados.cnpj} / IM ${dados.inscricaoMunicipal}`);

  // Este comando existe justamente para testar credencial: sempre pergunta,
  // a menos que ja esteja no .env.
  const { usuario, senha } = await obterCredenciais(args.includes('--perguntar'));
  console.log('\nConsultando um RPS inexistente (operacao de leitura) ...');

  const envelope = montarEnvelope(
    'consultarNfsePorRps',
    montarConsultarNfsePorRps({ numero: 999_999_999, serie: 'TESTE', tipo: 1 }, dados),
    usuario,
    senha,
  );

  const resposta = await comRetentativa(() =>
    enviarSoap(url, 'consultarNfsePorRps', envelope, config.HTTP_TIMEOUT_MS),
  );
  console.log(`HTTP ${resposta.status}`);
  console.log(`Resposta:  ${salvar('teste-acesso-resposta.xml', resposta.xml)}`);

  const resultado = interpretarResposta(resposta.xml);
  const textoErros = [
    resultado.falhaSoap ?? '',
    ...resultado.erros.map((e) => `${e.codigo ?? ''} ${e.mensagem ?? ''} ${e.correcao ?? ''}`),
  ].join(' ');

  console.log('\n--- VEREDITO ---');
  if (PADROES_CREDENCIAL.test(textoErros)) {
    console.log('CREDENCIAL RECUSADA — mas o webservice esta no ar e entendeu a requisicao.');
    console.log('Transporte, envelope e XML estao corretos; falta apenas credencial valida.');
    console.log('\nSe voce usou o SEU login do portal aqui, entao o WS exige liberacao');
    console.log('especifica: peca por escrito ao Setor de Tributos (tributos@piratininga.sp.gov.br)');
    console.log('citando "liberacao de credenciamento para emissao de nota fiscal eletronica"');
    console.log('e deixe claro que e para acesso via webservice/integracao.');
    console.log(`\nMensagem do servidor: ${textoErros.trim()}`);
    process.exitCode = 1;
    return;
  }

  if (resultado.erros.length > 0) {
    console.log('AUTENTICACAO ACEITA — o servidor processou a consulta e respondeu no nivel');
    console.log('de negocio (o RPS de teste nao existe, o que era esperado).');
    console.log('Ou seja: da para integrar com essas credenciais. Proximo passo: emitir em');
    console.log('homologacao ou emitir de verdade com --producao.');
    console.log(`\nMensagem do servidor: ${textoErros.trim()}`);
    return;
  }

  if (resultado.nfse) {
    console.log('AUTENTICACAO ACEITA e o servidor ate devolveu uma NFS-e (inesperado para um');
    console.log('RPS de teste, mas o acesso funciona).');
    return;
  }

  console.log('Resposta sem mensagens reconheciveis — abra o XML salvo em saida/ para ver.');
}

principal().catch((erro: unknown) => {
  console.error(`\nERRO: ${diagnosticar(erro)}`);
  process.exitCode = 1;
});
