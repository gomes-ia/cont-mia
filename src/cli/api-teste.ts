import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { inspecionarWindows } from '../assinatura/windows.js';
import { criarTransporteWindows } from '../envio/transporte.js';
import type { PedidoHttp } from '../api/nacional.js';

/**
 * Diagnostico da API do Sistema Nacional, SO LEITURA, no ambiente de TREINO.
 * Usa o certificado da 2RL pelo Windows (um unico PIN) para descobrir:
 *   - qual caminho da API responde (com ou sem /API/);
 *   - se o servidor aceita o certificado (autenticacao);
 *   - se Piratininga esta parametrizada no convenio;
 *   - o swagger oficial, que so abre com certificado (salvo em wsdl/api/).
 * Nada e emitido, nada e enviado alem de consultas (GET).
 *
 * uso: npm run api-teste
 */

const DPS_INEXISTENTE = 'DPS353940023730587200017800001000000000099999';

async function principal(): Promise<void> {
  const info = await inspecionarWindows({ cnpj: config.PRESTADOR_CNPJ ?? '' });
  console.log(`Certificado: ${info.subject.replace('CN=', '').split(',')[0]}`);
  console.log('Ambiente: TREINO (producao restrita). So consultas (GET). O Windows vai pedir o PIN uma vez.\n');

  const comApi = config.NFSE_API_TREINO;
  const semApi = comApi.replace('/API/SefinNacional', '/SefinNacional');
  const adn = 'https://adn.producaorestrita.nfse.gov.br';

  const pedidos: PedidoHttp[] = [
    { id: 'dps-inexistente (com /API)', metodo: 'GET', url: `${comApi}/dps/${DPS_INEXISTENTE}` },
    { id: 'dps-inexistente (sem /API)', metodo: 'GET', url: `${semApi}/dps/${DPS_INEXISTENTE}` },
    { id: 'convenio Piratininga (sefin)', metodo: 'GET', url: `${comApi}/parametros_municipais/3539400/convenio` },
    { id: 'convenio Piratininga (adn)', metodo: 'GET', url: `${adn}/parametrizacao/3539400/convenio` },
    { id: 'swagger sefin /docs/v1', metodo: 'GET', url: `${comApi}/docs/v1/swagger.json` },
    { id: 'swagger sefin /swagger/v1', metodo: 'GET', url: `${comApi}/swagger/v1/swagger.json` },
    { id: 'swagger sefin /docs/index', metodo: 'GET', url: `${comApi}/docs/index` },
    { id: 'swagger contribuintes (adn)', metodo: 'GET', url: `${adn}/contribuintes/docs/v1/swagger.json` },
  ];

  const respostas = await criarTransporteWindows(info.thumbprint)(pedidos);

  const pasta = join('saida', 'api-teste');
  mkdirSync(pasta, { recursive: true });
  mkdirSync(join('wsdl', 'api'), { recursive: true });

  for (const p of pedidos) {
    const r = respostas.find((x) => x.id === p.id);
    const status = r?.status !== undefined ? `HTTP ${r.status}` : `falha: ${r?.erroRede ?? 'sem resposta'}`;
    const corpo = (r?.corpo ?? '').replace(/\s+/g, ' ').trim();
    console.log(`- ${p.id}\n    ${p.url}\n    ${status}${corpo !== '' ? ` | ${corpo.slice(0, 160)}` : ''}`);
    const arquivo = join(pasta, `${Date.now()}-${p.id.replace(/[^a-z0-9]+/gi, '-')}.txt`);
    writeFileSync(arquivo, `${p.url}\n${status}\n\n${r?.corpo ?? ''}`, 'utf8');
    if (p.id.startsWith('swagger') && r?.status === 200 && (r.corpo ?? '').length > 0) {
      const destino = join('wsdl', 'api', `${p.id.replace(/[^a-z0-9]+/gi, '-')}.txt`);
      writeFileSync(destino, r.corpo ?? '', 'utf8');
      console.log(`    >> swagger salvo em ${destino}`);
    }
  }

  console.log('\nComo ler: HTTP 404 com JSON no "dps-inexistente" = caminho certo e certificado aceito.');
  console.log('HTTP 403/496 ou falha de conexao = caminho errado ou certificado recusado.');
  console.log('Mande este resultado para ajustar NFSE_API_TREINO (ou a leitura da resposta) se algo destoar.');
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
