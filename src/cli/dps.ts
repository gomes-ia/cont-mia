import { config, prestadorNacional } from '../config.js';
import { carregarModelos, gerarNota, lerEstado } from '../modelos.js';
import { dhEmiBrasilia, montarDps } from '../xml/dps-nacional.js';
import { validarDpsXsd } from '../xml/validar-xsd.js';
import { salvar } from '../saida.js';
import { arredondar } from '../modelos.js';

/**
 * Gera o DPS (padrao nacional 1.02) das notas do mes, para CONFERENCIA.
 * Nao assina e nao transmite nada: so monta, valida no esquema oficial e salva.
 *
 * uso: npm run dps -- --competencia 2026-12 [--emissao 2026-12-14]
 *                     [--modelos orbe,eroprime] [--ndps 1] [--producao-restrita]
 */

const brl = (v: number): string =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  const valor = (nome: string): string | undefined => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const hoje = new Date().toLocaleDateString('sv-SE');
  const emissao = valor('emissao') ?? hoje;
  const competencia = valor('competencia') ?? emissao.slice(0, 7);
  const filtro = valor('modelos')?.split(',').map((m) => m.trim());
  const estado = lerEstado() as { proximoDps?: number };
  let nDps = Number(valor('ndps') ?? estado.proximoDps ?? 1);
  const tpAmb = args.includes('--producao-restrita') ? 2 : 1;

  const modelos = carregarModelos().filter((m) => filtro === undefined || filtro.includes(m.id));
  if (modelos.length === 0) throw new Error('nenhum modelo selecionado');

  console.log(`Competencia ${competencia} | emissao ${emissao} | serie ${config.DPS_SERIE} | ambiente ${tpAmb === 1 ? 'producao' : 'producao restrita'}`);
  console.log('RASCUNHO: nao assinado, nao transmitido.\n');

  for (const modelo of modelos) {
    const gerada = gerarNota(modelo, competencia, nDps, emissao);
    const { xml, id } = montarDps(gerada.nota, {
      tpAmb,
      dhEmi: dhEmiBrasilia(),
      verAplic: 'emissor-ia-0.1.0',
      serie: config.DPS_SERIE,
      nDPS: nDps,
      prestador: prestadorNacional(),
    });

    const xsd = await validarDpsXsd(xml);
    const arquivo = salvar(`dps-${modelo.id}.xml`, xml);
    const base = gerada.valorServicos;
    const trib = gerada.nota.nacional?.valorAproximadoTributos;

    console.log(`${modelo.tomador.razaoSocial}`);
    console.log(`  Id do DPS:        ${id}`);
    console.log(`  nDPS / serie:     ${nDps} / ${config.DPS_SERIE}`);
    console.log(`  Valor:            R$ ${brl(base)}  (ISS retido: ${gerada.nota.servico.issRetido === 1 ? 'SIM' : 'nao'})`);
    console.log(`  Tributos aprox.:  federal ${brl(trib?.federal ?? 0)} | estadual ${brl(trib?.estadual ?? 0)} | municipal ${brl(trib?.municipal ?? 0)}`);
    console.log(`  IBS/CBS (previa): CBS 0,90% = ${brl(arredondar(base * 0.009))} | IBS 0,10% = ${brl(arredondar(base * 0.001))}  (quem calcula e o sistema nacional)`);
    console.log(`  Esquema oficial:  ${xsd.valido ? 'VALIDO' : 'INVALIDO'}`);
    for (const erro of xsd.erros) console.log(`    - ${erro}`);
    console.log(`  Arquivo:          ${arquivo}\n`);
    nDps += 1;
  }
}

principal().catch((erro: Error) => {
  console.error(`\nERRO: ${erro.message}`);
  process.exitCode = 1;
});
