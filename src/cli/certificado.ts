import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { config, prestadorNacional } from '../config.js';
import { carregarModelos, gerarNota } from '../modelos.js';
import { carregarPfx, type Certificado } from '../assinatura/certificado.js';
import { inspecionar, type Nivel } from '../assinatura/inspecionar.js';
import { assinarDps, type AlgoritmoDps } from '../assinatura/assinar-dps.js';
import { verificarAssinatura } from '../assinatura/assinar.js';
import { dhEmiBrasilia, montarDps } from '../xml/dps-nacional.js';
import { validarDpsXsd } from '../xml/validar-xsd.js';
import { exigirTerminalInterativo, perguntar } from '../terminal.js';
import { rodarWindows } from './certificado-windows.js';

/**
 * Verificador do certificado digital (e-CNPJ A1). Nao envia nada para a prefeitura
 * nem para o Sistema Nacional, a menos que voce passe --mtls (e entao so faz um GET
 * de teste no ambiente de producao restrita).
 *
 * uso: npm run certificado                       (certificado instalado no Windows; pede o PIN do token)
 *      npm run certificado -- [--sem-pin] [--ambos] [--cnpj N] [--thumbprint X]
 *      npm run certificado -- "caminho/do/certificado.pfx" [--senha-do-env] [--mtls]   (arquivo)
 *
 * A senha e pedida no terminal (digitacao escondida) e nao e gravada em lugar nenhum.
 */

const MARCA: Record<Nivel, string> = { ok: '[OK]', aviso: '[!] ', erro: '[X] ' };

function linha(nivel: Nivel, item: string, detalhe: string): void {
  console.log(`  ${MARCA[nivel]} ${item.padEnd(22)} ${detalhe}`);
}

async function testeDeAssinatura(cert: Certificado): Promise<Nivel> {
  const modelo = carregarModelos()[0];
  if (modelo === undefined) {
    linha('aviso', 'Teste de assinatura', 'nenhum modelo ativo em modelos/ para montar um DPS de teste');
    return 'aviso';
  }
  const hoje = new Date().toLocaleDateString('sv-SE');
  const gerada = gerarNota(modelo, hoje.slice(0, 7), 1, hoje);
  const { xml } = montarDps(gerada.nota, {
    tpAmb: 2,
    dhEmi: dhEmiBrasilia(),
    verAplic: 'emissor-ia-0.1.0',
    serie: config.DPS_SERIE,
    nDPS: 1,
    prestador: prestadorNacional(),
  });

  let pior: Nivel = 'ok';
  for (const algoritmo of ['sha256', 'sha1'] as AlgoritmoDps[]) {
    try {
      const assinado = assinarDps(xml, cert, algoritmo);
      const fecha = verificarAssinatura(assinado, cert);
      const xsd = await validarDpsXsd(assinado);
      const ok = fecha && xsd.valido;
      const padrao = algoritmo === config.ASSINATURA_DPS ? ' (padrao do .env)' : '';
      linha(
        ok ? 'ok' : 'erro',
        `Assinatura ${algoritmo}`,
        `${fecha ? 'fecha' : 'NAO fecha'} localmente; esquema oficial ${xsd.valido ? 'valido' : 'INVALIDO'}${padrao}`,
      );
      for (const e of xsd.erros) console.log(`        - ${e}`);
      if (!ok) pior = 'erro';
    } catch (erro) {
      linha('erro', `Assinatura ${algoritmo}`, (erro as Error).message);
      pior = 'erro';
    }
  }
  return pior;
}

/** GET de teste na producao restrita, autenticando com o certificado (mTLS). */
function testeMtls(caminho: string, senha: string): Promise<void> {
  const host = 'sefin.producaorestrita.nfse.gov.br';
  return new Promise((resolve) => {
    const req = request(
      {
        host,
        path: '/',
        method: 'GET',
        pfx: readFileSync(caminho),
        passphrase: senha,
        timeout: 20_000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // qualquer resposta HTTP significa que o handshake com o certificado foi aceito
        // (sem certificado valido o servidor corta com 496/alerta TLS)
        const aceito = status !== 496 && status !== 401;
        linha(
          aceito ? 'ok' : 'erro',
          'mTLS (producao restrita)',
          `${host} respondeu HTTP ${status}${aceito ? ': o servidor aceitou o certificado' : ': certificado recusado'}`,
        );
        res.resume();
        resolve();
      },
    );
    req.on('timeout', () => {
      req.destroy();
      linha('erro', 'mTLS (producao restrita)', 'tempo esgotado');
      resolve();
    });
    req.on('error', (erro: NodeJS.ErrnoException) => {
      const dicaCa =
        erro.code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' || erro.code === 'SELF_SIGNED_CERT_IN_CHAIN'
          ? ' O Node nao confia na cadeia do servidor; rode com a variavel NODE_OPTIONS=--use-system-ca.'
          : '';
      linha('erro', 'mTLS (producao restrita)', `${erro.code ?? erro.name}: ${erro.message}.${dicaCa}`);
      resolve();
    });
    req.end();
  });
}

async function principal(): Promise<void> {
  const args = process.argv.slice(2);

  // Sem arquivo informado, no Windows, usa o certificado instalado no proprio Windows
  // (token/cartao A3 ou A1). Para testar um arquivo: informe o caminho ou use --pfx.
  const caminhos = args.filter((a, i) => !a.startsWith('--') && !['--cnpj', '--thumbprint'].includes(args[i - 1] ?? ''));
  const usarArquivo = args.includes('--pfx') || caminhos.length > 0;
  if (!usarArquivo && process.platform === 'win32') {
    await rodarWindows(args);
    return;
  }

  const caminho = caminhos[0] ?? config.CERT_PFX_CAMINHO;

  console.log(`Certificado: ${caminho}\n`);

  let senha: string;
  if (args.includes('--senha-do-env')) {
    senha = config.CERT_PFX_SENHA;
  } else {
    exigirTerminalInterativo();
    senha = await perguntar('  Senha do certificado: ', { oculto: true });
  }

  let cert: Certificado;
  try {
    cert = carregarPfx(caminho, senha);
  } catch (erro) {
    linha('erro', 'Abrir o arquivo', (erro as Error).message);
    console.log('\nVEREDITO: NAO USAR (nao foi possivel abrir o certificado).');
    process.exitCode = 1;
    return;
  }
  linha('ok', 'Abrir o arquivo', 'senha correta, chave privada e certificado encontrados');

  const relatorio = inspecionar(cert, config.PRESTADOR_CNPJ);
  for (const v of relatorio.verificacoes) linha(v.nivel, v.item, v.detalhe);

  const niveis: Nivel[] = relatorio.verificacoes.map((v) => v.nivel);
  niveis.push(await testeDeAssinatura(cert));
  if (args.includes('--mtls')) {
    await testeMtls(caminho, senha);
  } else {
    linha('aviso', 'mTLS (producao restrita)', 'nao testado (use --mtls para fazer um GET de teste no ambiente de treino)');
  }

  console.log('');
  if (niveis.includes('erro')) {
    console.log('VEREDITO: NAO USAR ainda. Corrija os itens [X] acima.');
    process.exitCode = 1;
  } else if (niveis.includes('aviso')) {
    console.log('VEREDITO: PODE USAR, com ressalvas. Leia os itens [!] acima.');
  } else {
    console.log('VEREDITO: PRONTO para assinar e autenticar.');
  }
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
