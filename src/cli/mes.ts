import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, prestador, urlWs, type Ambiente } from '../config.js';
import {
  carregarModelos,
  chaveEmissao,
  gerarNota,
  lerEstado,
  salvarEstado,
  type NotaGerada,
} from '../modelos.js';
import { fichaCobranca, fichaEmissorNacional } from '../fichas.js';
import { montarGerarNfseEnvio } from '../xml/gerar-nfse.js';
import { assinarXml, verificarAssinatura } from '../assinatura/assinar.js';
import { avisarValidade, carregarPfx } from '../assinatura/certificado.js';
import { enviarSoap, montarEnvelope } from '../soap/cliente.js';
import { descreverResultado, interpretarResposta } from '../soap/resposta.js';
import { salvar } from '../saida.js';
import { diagnosticar, ehFalhaDeRede } from '../rede.js';
import { obterCredenciais } from '../credenciais.js';

/**
 * Gera as notas do mes a partir dos modelos.
 *
 * uso: npm run mes                          -> competencia = mes atual
 *      npm run mes -- --competencia 2026-08
 *      npm run mes -- --competencia 2026-12 --emissao 2026-12-14   (ensaio com data fixa)
 *      npm run mes -- --emitir              -> tenta transmitir pelo webservice
 *      npm run mes -- --emitir --producao
 */

const brl = (v: number): string =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function competenciaPadrao(): string {
  const agora = new Date();
  return `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}`;
}

async function transmitir(
  geradas: NotaGerada[],
  ambiente: Ambiente,
  semAssinatura: boolean,
  perguntar: boolean,
): Promise<void> {
  const dadosPrestador = prestador();
  const { usuario, senha } = await obterCredenciais(perguntar);
  const url = urlWs(ambiente);

  const certificado = semAssinatura
    ? undefined
    : carregarPfx(config.CERT_PFX_CAMINHO, config.CERT_PFX_SENHA);
  if (certificado !== undefined) avisarValidade(certificado);

  const estado = lerEstado();

  for (const gerada of geradas) {
    const { xml, id } = montarGerarNfseEnvio(gerada.nota, dadosPrestador);
    let documento = xml;
    if (certificado !== undefined) {
      documento = assinarXml(xml, {
        elementoReferenciado: 'InfDeclaracaoPrestacaoServico',
        elementoPai: 'Rps',
        certificado,
        modoC14n: config.ASSINATURA_C14N,
      });
      if (!verificarAssinatura(documento, certificado)) {
        console.error(`  ${gerada.modelo.id}: assinatura nao fecha localmente — pulando.`);
        continue;
      }
    }

    const envelope = montarEnvelope('gerarNfse', documento, usuario, senha);
    console.log(`\n> ${gerada.modelo.descricao} (RPS ${gerada.nota.rps.numero})`);

    let resposta;
    try {
      resposta = await enviarSoap(url, 'gerarNfse', envelope, config.HTTP_TIMEOUT_MS);
    } catch (erro) {
      // Emissao nao e idempotente: nunca repetir automaticamente.
      console.error(`  ${diagnosticar(erro)}`);
      if (ehFalhaDeRede(erro)) {
        console.error(
          `  NAO reenvie sem consultar: npm run consultar -- --numero ${gerada.nota.rps.numero} --serie 1`,
        );
      }
      break;
    }

    salvar(`mes-${id}-resposta.xml`, resposta.xml);
    const resultado = interpretarResposta(resposta.xml);
    console.log(`  ${descreverResultado(resultado)}`);

    if (resultado.ok) {
      estado.emitidos[chaveEmissao(gerada.nota.competencia.slice(0, 7), gerada.modelo.id)] = {
        rps: gerada.nota.rps.numero,
        em: new Date().toISOString(),
      };
      estado.proximoRps = Math.max(estado.proximoRps, gerada.nota.rps.numero + 1);
      salvarEstado(estado);
    }
  }
}

async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const valor = (nome: string): string | undefined => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const competencia = valor('competencia') ?? competenciaPadrao();
  const emitir = args.includes('--emitir');
  const ambiente: Ambiente = args.includes('--producao')
    ? 'producao'
    : args.includes('--homologacao')
      ? 'homologacao'
      : config.NFSE_AMBIENTE;

  const modelos = carregarModelos();
  if (modelos.length === 0) {
    throw new Error('Nenhum modelo ativo em modelos/*.json — crie um a partir de modelos/exemplo.json');
  }

  const estado = lerEstado();
  // Data local (sv-SE = AAAA-MM-DD). toISOString() usaria UTC e viraria o dia a noite.
  const hoje = valor('emissao') ?? new Date().toLocaleDateString('sv-SE');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hoje)) throw new Error('--emissao deve ser AAAA-MM-DD');
  let proximo = estado.proximoRps;

  const geradas: NotaGerada[] = [];
  const jaEmitidos: string[] = [];

  for (const modelo of modelos) {
    if (estado.emitidos[chaveEmissao(competencia, modelo.id)] !== undefined) {
      jaEmitidos.push(modelo.descricao);
      continue;
    }
    geradas.push(gerarNota(modelo, competencia, proximo, hoje));
    proximo += 1;
  }

  console.log(`Competencia: ${competencia}`);
  console.log(`Modelos ativos: ${modelos.length}`);
  if (jaEmitidos.length > 0) {
    console.log(`Ja emitidos nesta competencia (pulados): ${jaEmitidos.join(', ')}`);
  }
  if (geradas.length === 0) {
    console.log('\nNada a fazer — todas as notas desta competencia ja foram emitidas.');
    return;
  }

  mkdirSync('notas', { recursive: true });
  let totalBruto = 0;
  let totalIss = 0;

  const fichas: string[] = [];
  console.log('');
  for (const g of geradas) {
    const arquivo = join('notas', `${competencia}-${g.modelo.id}.json`);
    writeFileSync(arquivo, JSON.stringify(g.nota, null, 2), 'utf8');
    totalBruto += g.valorServicos;
    totalIss += g.valorIss;
    fichas.push(fichaEmissorNacional(g));
    console.log(
      `  RPS ${String(g.nota.rps.numero).padStart(3)} | ${g.modelo.descricao.padEnd(38)} | ` +
        `R$ ${brl(g.valorServicos).padStart(12)} | ISS ${brl(g.valorIss).padStart(9)} | ${arquivo}`,
    );
  }

  const cobrancas = geradas.map((g) => fichaCobranca(g)).join('');
  const documento =
    fichas.join('\n') +
    `${'='.repeat(66)}\nCOBRANCAS PARA LANCAR NO NUBANK PJ\n${'='.repeat(66)}\n\n` +
    cobrancas +
    `TOTAL BRUTO: R$ ${brl(totalBruto)}\nTOTAL ISS:   R$ ${brl(totalIss)}\n`;

  const caminhoFicha = salvar(`fichas-${competencia}.txt`, documento);

  console.log(`\n  TOTAL BRUTO: R$ ${brl(totalBruto)}   |   ISS: R$ ${brl(totalIss)}`);
  console.log(`\nFichas de preenchimento e cobranca: ${caminhoFicha}`);

  if (!emitir) {
    console.log(
      '\nPara transmitir pelo webservice: npm run mes -- --emitir --producao' +
        '\nPara emitir pelo portal: abra a ficha acima e preencha na ordem da tela.',
    );
    return;
  }

  await transmitir(geradas, ambiente, args.includes('--sem-assinatura'), args.includes('--perguntar'));
}

principal().catch((erro: unknown) => {
  console.error(`\nERRO: ${diagnosticar(erro)}`);
  process.exitCode = 1;
});
