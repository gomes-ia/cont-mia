import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config, prestadorNacional } from '../config.js';
import { carregarModelos, gerarNota } from '../modelos.js';
import { verificarAssinatura } from '../assinatura/assinar.js';
import type { Nivel } from '../assinatura/inspecionar.js';
import {
  assinarNoWindows,
  derParaPem,
  inspecionarWindows,
  type InfoWindows,
} from '../assinatura/windows.js';
import { dhEmiBrasilia, montarDps } from '../xml/dps-nacional.js';
import { validarDpsXsd } from '../xml/validar-xsd.js';
import { salvar } from '../saida.js';

const MARCA: Record<Nivel, string> = { ok: '[OK]', aviso: '[!] ', erro: '[X] ' };
const linha = (nivel: Nivel, item: string, detalhe: string): void =>
  console.log(`  ${MARCA[nivel]} ${item.padEnd(22)} ${detalhe}`);

function verificacoes(info: InfoWindows, cnpjEsperado: string | undefined): Array<[Nivel, string, string]> {
  const v: Array<[Nivel, string, string]> = [];
  const agora = new Date();
  const ate = new Date(info.notAfter);
  const restantes = Math.floor((ate.getTime() - agora.getTime()) / 86_400_000);

  v.push(['ok', 'Titular', info.subject.replace('CN=', '').split(',')[0] ?? info.subject]);

  if (info.cnpj === null) v.push(['erro', 'CNPJ no certificado', 'nao encontrei o CNPJ no nome do certificado']);
  else if (cnpjEsperado === undefined) v.push(['aviso', 'CNPJ no certificado', `${info.cnpj} (sem PRESTADOR_CNPJ para comparar)`]);
  else if (info.cnpj === cnpjEsperado) v.push(['ok', 'CNPJ no certificado', `${info.cnpj} = CNPJ do prestador`]);
  else v.push(['erro', 'CNPJ no certificado', `${info.cnpj} NAO e o do prestador (${cnpjEsperado})`]);

  if (restantes < 0) v.push(['erro', 'Validade', `VENCIDO em ${ate.toLocaleDateString('pt-BR')}`]);
  else if (restantes <= 30) v.push(['aviso', 'Validade', `vence em ${restantes} dia(s), ${ate.toLocaleDateString('pt-BR')}`]);
  else v.push(['ok', 'Validade', `ate ${ate.toLocaleDateString('pt-BR')} (${restantes} dias)`]);

  v.push([
    'ok',
    'Tipo',
    info.ehToken
      ? `token/cartao (A3), provedor ${info.provedor}. A chave fica no dispositivo; o Windows pede o PIN.`
      : `instalado no Windows (software), provedor ${info.provedor}`,
  ]);
  v.push(['ok', 'Exportavel', info.exportavel ? 'sim' : 'nao (esperado para token/cartao; por isso nao existe arquivo .pfx)']);

  v.push(/icp-brasil/i.test(info.issuer) ? ['ok', 'Emissor', info.issuer] : ['aviso', 'Emissor', `${info.issuer} (nao reconheci como ICP-Brasil pelo nome)`]);
  v.push(info.bits >= 2048 ? ['ok', 'Chave RSA', `${info.bits} bits`] : ['erro', 'Chave RSA', `${info.bits} bits (minimo 2048)`]);

  v.push(
    info.cadeiaOk
      ? ['ok', 'Cadeia', `${info.cadeiaTotal} certificados, confiavel neste Windows`]
      : ['aviso', 'Cadeia', `o Windows nao fechou a cadeia (${info.cadeiaStatus.join(', ') || 'sem detalhe'}). Falta instalar a cadeia ICP-Brasil da sua AC.`],
  );

  if (info.keyUsage === '') v.push(['aviso', 'Uso da chave', 'sem extensao keyUsage']);
  else if (/DigitalSignature|NonRepudiation/i.test(info.keyUsage)) v.push(['ok', 'Uso da chave', info.keyUsage]);
  else v.push(['erro', 'Uso da chave', `${info.keyUsage}: nao permite assinatura digital`]);

  if (info.eku.length === 0) v.push(['aviso', 'Autenticacao TLS', 'sem extKeyUsage; a API (mTLS) exige autenticacao de cliente']);
  else if (info.eku.some((e) => /client|cliente/i.test(e))) v.push(['ok', 'Autenticacao TLS', 'serve para autenticar na API']);
  else v.push(['erro', 'Autenticacao TLS', `${info.eku.join(', ')}: sem autenticacao de cliente`]);

  return v;
}

export async function rodarWindows(args: string[]): Promise<void> {
  const valor = (nome: string): string | undefined => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const cnpj = valor('cnpj') ?? config.PRESTADOR_CNPJ;
  const thumbprint = valor('thumbprint');

  console.log(`Certificado: 2RL (CNPJ ${cnpj ?? '?'}), pelo repositorio do Windows. O PIN do token e pedido a cada uso.\n`);

  let info: InfoWindows;
  try {
    info = await inspecionarWindows(thumbprint !== undefined ? { thumbprint } : { cnpj: cnpj ?? '' });
  } catch (erro) {
    linha('erro', 'Localizar', (erro as Error).message);
    console.log('\n  Confira se o token da 2RL esta conectado e se PRESTADOR_CNPJ esta certo no .env.');
    console.log('\nVEREDITO: NAO USAR (certificado nao encontrado).');
    process.exitCode = 1;
    return;
  }

  const niveis: Nivel[] = [];
  for (const [nivel, item, detalhe] of verificacoes(info, cnpj)) {
    niveis.push(nivel);
    linha(nivel, item, detalhe);
  }

  if (args.includes('--sem-pin')) {
    linha('aviso', 'Teste de assinatura', 'pulado (--sem-pin): nao usa a chave, nao pede PIN');
    niveis.push('aviso');
  } else {
    const modelo = carregarModelos()[0];
    if (modelo === undefined) {
      linha('aviso', 'Teste de assinatura', 'sem modelo ativo para montar o DPS de teste');
      niveis.push('aviso');
    } else {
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
      const entrada = resolve(salvar('teste-dps-windows.xml', xml));
      const algoritmos: Array<'sha256' | 'sha1'> = args.includes('--ambos') ? ['sha256', 'sha1'] : [config.ASSINATURA_DPS];

      console.log('\n  >> Vou assinar um DPS de TESTE (ambiente de treino, nada e enviado).');
      if (info.ehToken) console.log('  >> O Windows vai abrir a janela do PIN do token. Digite o PIN la.');

      for (const algoritmo of algoritmos) {
        const saida = entrada.replace('.xml', `-${algoritmo}-assinado.xml`);
        try {
          await assinarNoWindows({ entrada, saida, algoritmo, thumbprint: info.thumbprint });
          const assinado = readFileSync(saida, 'utf8');
          const fecha = verificarAssinatura(assinado, { certificadoPem: derParaPem(info.pem) });
          const xsd = await validarDpsXsd(assinado);
          const ok = fecha && xsd.valido;
          linha(
            ok ? 'ok' : 'erro',
            `Assinatura ${algoritmo}`,
            `${fecha ? 'fecha' : 'NAO fecha'}; esquema oficial ${xsd.valido ? 'valido' : 'INVALIDO'}${algoritmo === config.ASSINATURA_DPS ? ' (padrao do .env)' : ''}`,
          );
          for (const e of xsd.erros) console.log(`        - ${e}`);
          niveis.push(ok ? 'ok' : 'erro');
        } catch (erro) {
          linha('erro', `Assinatura ${algoritmo}`, (erro as Error).message);
          niveis.push('erro');
        }
      }
    }
  }

  linha('aviso', 'mTLS (envio pela API)', 'ainda nao implementado no modo Windows (proxima etapa)');
  niveis.push('aviso');

  console.log('');
  if (niveis.includes('erro')) {
    console.log('VEREDITO: NAO USAR ainda. Corrija os itens [X] acima.');
    process.exitCode = 1;
  } else if (niveis.includes('aviso')) {
    console.log('VEREDITO: PODE USAR para assinar, com ressalvas. Leia os itens [!] acima.');
  } else {
    console.log('VEREDITO: PRONTO.');
  }
}
