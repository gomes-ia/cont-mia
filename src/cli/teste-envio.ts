import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Autoteste do fluxo de envio, 100% SIMULADO: sem certificado, sem PIN, sem rede.
 * Os perfis sao copiados para uma pasta temporaria (PERFIS_DIR), entao nada do estado real
 * e tocado.
 *
 * uso: npm run teste-envio
 */

// O teste grava arquivos em saida/envios (XML, PDF): guarda o que ja existe para apagar so o que ele criar.
function listar(pasta: string): string[] {
  if (!existsSync(pasta)) return [];
  return readdirSync(pasta).flatMap((n) => {
    const c = join(pasta, n);
    return statSync(c).isDirectory() ? [c, ...listar(c)] : [c];
  });
}
const antesDoTeste = new Set(listar(join('saida', 'envios')));

const temporario = mkdtempSync(join(tmpdir(), 'emissor-ia-perfis-'));
process.env.PERFIS_DIR = temporario;
if (existsSync(join('dados', 'perfis'))) cpSync(join('dados', 'perfis'), temporario, { recursive: true });
// o teste parte do zero: sem o estado de emissoes reais (notas ja emitidas, numeracao, lotes)
for (const p of readdirSync(temporario)) rmSync(join(temporario, p, 'estado'), { recursive: true, force: true });

// importa DEPOIS de definir PERFIS_DIR (o modulo le a variavel ao carregar)
const { carregarPerfil, listarPerfis } = await import('../perfis.js');
const { prepararLote, emitirLote, descartarLote, limparTreino, verificarIncertas, registrarEmitidaNoPortal } = await import('../envio/lote.js');
const { assinadorSimulado, criarTransporteSimulado } = await import('../envio/transporte.js');
const { lerEnvios } = await import('../envio/estado.js');
const { pastaEstadoPerfil } = await import('../perfis.js');

let falhas = 0;
function confere(descricao: string, ok: boolean, detalhe = ''): void {
  console.log(`  ${ok ? '[OK]' : '[X] '} ${descricao}${!ok && detalhe !== '' ? `  -> ${detalhe}` : ''}`);
  if (!ok) falhas += 1;
}

const deps = { assinar: assinadorSimulado, transporte: criarTransporteSimulado() };
const data = { emissao: '2026-12-14' };

try {
  const leandro = carregarPerfil('leandro');
  const rayanne = carregarPerfil('rayanne');
  const todos = [{ modeloId: 'esapiens' }, { modeloId: 'orbe' }, { modeloId: 'eroprime' }];

  console.log('\n0. Perfis');
  confere('dois perfis cadastrados', listarPerfis().length === 2);
  confere('Leandro: Simples, certificado', leandro.empresa.regime === 'simples' && leandro.emissao.metodo === 'certificado');
  confere('Rayanne: MEI, gov.br', rayanne.empresa.regime === 'mei' && rayanne.emissao.metodo === 'govbr');

  console.log('\n1. Preparar o mes (Leandro, treino)');
  const lote = await prepararLote(leandro, { ambiente: 'treino', ano: 2026, mes: 12, ...data, itens: todos }, deps);
  confere('3 notas prontas', lote.itens.filter((i) => i.situacao === 'pronta').length === 3);
  confere('todas validas no esquema oficial', lote.itens.every((i) => i.xsdValido === true));
  confere('numeros de DPS sequenciais e unicos', new Set(lote.itens.map((i) => i.nDPS)).size === 3);
  confere('ficha e boleto gerados', lote.itens.every((i) => (i.ficha ?? '') !== '' && (i.boleto ?? '') !== ''));
  confere('ficha do Simples traz os valores aproximados', (lote.itens[0]?.ficha ?? '').includes('Preencher os valores monetarios'));

  console.log('\n2. Producao e treino sao separados');
  const lotePrd = await prepararLote(leandro, { ambiente: 'producao', ano: 2026, mes: 12, ...data, itens: [{ modeloId: 'orbe' }] }, deps);
  const emitidaPrd = await emitirLote(leandro, lotePrd.id, deps);
  confere('producao emite sem pedir confirmacao digitada', emitidaPrd[0]?.situacao === 'gerada');
  const notas = Object.values(lerEnvios(pastaEstadoPerfil('leandro')).notas);
  confere('fica registrada como producao, sem tocar no treino', notas.some((n) => n.ambiente === 'producao' && n.modeloId === 'orbe') && !notas.some((n) => n.ambiente === 'treino'));

  console.log('\n3. Emitir em treino');
  const emitidas = await emitirLote(leandro, lote.id, deps);
  confere('3 notas geradas', emitidas.filter((r) => r.situacao === 'gerada').length === 3);
  confere('cada uma com chave e numero', emitidas.every((r) => r.chave !== undefined && r.nNFSe !== undefined));
  confere('XML da NFS-e salvo', emitidas.every((r) => r.arquivoXml !== undefined));

  console.log('\n4. Anti-duplicidade');
  let reenvioBloqueado = false;
  try {
    await emitirLote(leandro, lote.id, deps);
  } catch {
    reenvioBloqueado = true;
  }
  confere('reenviar o mesmo lote e barrado', reenvioBloqueado);
  const outroLote = await prepararLote(leandro, { ambiente: 'treino', ano: 2026, mes: 12, ...data, itens: todos }, deps);
  confere('gerar o mes de novo marca todas como ja emitidas', outroLote.itens.every((i) => i.situacao === 'ja-emitida'));

  console.log('\n4b. Numeracao: sem buracos, descartar nao gasta numero');
  const antes = lerEnvios(pastaEstadoPerfil('leandro')).proximoDps['treino:' + (process.env.DPS_SERIE ?? '1')];
  const L1 = await prepararLote(leandro, { ambiente: 'treino', ano: 2028, mes: 1, emissao: '2028-01-05', itens: [{ modeloId: 'orbe' }, { modeloId: 'eroprime' }] }, deps);
  const nums1 = L1.itens.map((i) => i.nDPS);
  descartarLote(leandro, L1.id);
  const L2 = await prepararLote(leandro, { ambiente: 'treino', ano: 2028, mes: 1, emissao: '2028-01-05', itens: [{ modeloId: 'orbe' }, { modeloId: 'eroprime' }] }, deps);
  confere('gerar, descartar e gerar de novo reaproveita os mesmos numeros', JSON.stringify(nums1) === JSON.stringify(L2.itens.map((i) => i.nDPS)));
  confere('descartar nao consumiu numero', lerEnvios(pastaEstadoPerfil('leandro')).proximoDps['treino:' + (process.env.DPS_SERIE ?? '1')] === antes);
  const L3 = await prepararLote(leandro, { ambiente: 'treino', ano: 2028, mes: 2, emissao: '2028-02-05', itens: [{ modeloId: 'orbe' }] }, deps);
  confere('dois lotes abertos recebem o mesmo numero provisorio', L3.itens[0]?.nDPS === L2.itens[0]?.nDPS);
  await emitirLote(leandro, L2.id, deps);
  let barrado = false;
  try {
    await emitirLote(leandro, L3.id, deps);
  } catch (e) {
    barrado = (e as Error).message.includes('numeracao');
  }
  confere('lote com numero ultrapassado e barrado antes de enviar', barrado);
  const seq = Object.values(lerEnvios(pastaEstadoPerfil('leandro')).notas).filter((n) => n.ambiente === 'treino' && n.competencia === '2028-01').map((n) => n.nDPS).sort((a, b) => a - b);
  confere('numeros emitidos consecutivos', seq.every((n, i) => i === 0 || n === (seq[i - 1] ?? 0) + 1));
  let descarteEmitido = false;
  try {
    descartarLote(leandro, L2.id);
  } catch {
    descarteEmitido = true;
  }
  confere('lote ja emitido nao pode ser descartado', descarteEmitido);

  console.log('\n4c. Limpar treino nao toca na producao');
  const antesPrd = Object.values(lerEnvios(pastaEstadoPerfil('leandro')).notas).filter((n) => n.ambiente === 'producao').length;
  const lim = limparTreino(leandro);
  const aposLimpar = lerEnvios(pastaEstadoPerfil('leandro'));
  confere('apagou as notas de treino', lim.notas > 0 && !Object.values(aposLimpar.notas).some((n) => n.ambiente === 'treino'));
  confere('numeracao do treino zerada', !Object.keys(aposLimpar.proximoDps).some((k) => k.startsWith('treino:')));
  confere('producao intacta', Object.values(aposLimpar.notas).filter((n) => n.ambiente === 'producao').length === antesPrd && antesPrd > 0);
  const regerar = await prepararLote(leandro, { ambiente: 'treino', ano: 2026, mes: 12, ...data, itens: todos }, deps);
  confere('depois de limpar, o treino volta do numero 1', regerar.itens.every((i) => i.situacao === 'pronta') && regerar.itens[0]?.nDPS === 1);
  descartarLote(leandro, regerar.id);

  console.log('\n5. Rejeicao pelo Sistema Nacional libera nova tentativa');
  const loteRej = await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 1, emissao: '2027-01-05', itens: [{ modeloId: 'orbe' }] }, deps);
  const rej = await emitirLote(leandro, loteRej.id, { ...deps, transporte: criarTransporteSimulado({ rejeitar: ['orbe'] }) });
  confere('rejeicao traz o erro do servidor', rej[0]?.situacao === 'rejeitada' && (rej[0]?.erros?.[0] ?? '').includes('E0039'));
  const nova = await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 1, emissao: '2027-01-05', itens: [{ modeloId: 'orbe' }] }, deps);
  confere('depois de rejeitada, pode preparar de novo', nova.itens[0]?.situacao === 'pronta');

  console.log('\n6. Falha de rede NAO vira rejeicao: fica incerta e bloqueia');
  const loteNet = await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 2, emissao: '2027-02-05', itens: [{ modeloId: 'eroprime' }] }, deps);
  const net = await emitirLote(leandro, loteNet.id, { ...deps, transporte: criarTransporteSimulado({ falhaRede: ['eroprime'] }) });
  confere('resultado incerto', net[0]?.situacao === 'incerta');
  const bloqueada = await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 2, emissao: '2027-02-05', itens: [{ modeloId: 'eroprime' }] }, deps);
  confere('novo envio fica bloqueado ate verificar', bloqueada.itens[0]?.situacao === 'bloqueada');
  const verif = await verificarIncertas(leandro, 'treino', criarTransporteSimulado());
  confere('verificacao (404 no Sistema Nacional) libera o reenvio', verif[0]?.situacao === 'rejeitada');
  const liberada = await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 2, emissao: '2027-02-05', itens: [{ modeloId: 'eroprime' }] }, deps);
  confere('agora pode preparar de novo', liberada.itens[0]?.situacao === 'pronta');

  console.log('\n7. Nota avulsa (outro tomador)');
  const avulsa = await prepararLote(
    leandro,
    { ambiente: 'treino', ano: 2027, mes: 3, emissao: '2027-03-05', itens: [], manual: { cpfCnpj: '52998224725', razaoSocial: 'Pessoa de Teste', valor: 150, descricao: 'CONSULTORIA AVULSA' } },
    deps,
  );
  confere('CPF valido gera nota pronta', avulsa.itens[0]?.situacao === 'pronta');
  confere('avulsa nunca marca retencao', (avulsa.itens[0]?.ficha ?? '').includes('NAO retido'));
  let recusouCpf = false;
  try {
    await prepararLote(leandro, { ambiente: 'treino', ano: 2027, mes: 3, itens: [], manual: { cpfCnpj: '11111111111', razaoSocial: 'X', valor: 1, descricao: 'Y' } }, deps);
  } catch {
    recusouCpf = true;
  }
  confere('CPF invalido e recusado', recusouCpf);

  console.log('\n8. Rayanne (MEI, emissao pelo portal gov.br)');
  const loteR = await prepararLote(rayanne, { ambiente: 'producao', ano: 2026, mes: 12, ...data, itens: [{ modeloId: 'orbe' }] }, deps);
  const itemR = loteR.itens[0];
  confere('so a ORBE, pronta, sem DPS nem assinatura', loteR.itens.length === 1 && itemR?.situacao === 'pronta' && itemR.arquivoDps === undefined);
  confere('valor padrao R$ 5.000,00', itemR?.valor === 5000);
  const fichaR = itemR?.ficha ?? '';
  confere('ficha de MEI (sem regime de apuracao)', fichaR.includes('Microempreendedor Individual') && fichaR.includes('nao se aplica ao MEI'));
  confere('ficha com o servico dela (23.01.01, NBS 114093000)', fichaR.includes('23.01.01') && fichaR.includes('114093000'));
  confere('descricao nova do servico', fichaR.includes('para campanhas, redes sociais, materiais institucionais'));
  confere('IBS/CBS completo (100301, 000, 000001)', fichaR.includes('100301') && fichaR.includes('000001'));
  confere('MEI nao informa valor aproximado de tributos', fichaR.includes('MEI nao informou valores'));
  let recusouEmitir = false;
  try {
    await emitirLote(rayanne, loteR.id, deps);
  } catch (erro) {
    recusouEmitir = (erro as Error).message.includes('portal');
  }
  confere('emitir pelo app e recusado (ela emite no portal)', recusouEmitir);
  registrarEmitidaNoPortal(rayanne, loteR.id, 'orbe', '3');
  const depois = await prepararLote(rayanne, { ambiente: 'producao', ano: 2026, mes: 12, ...data, itens: [{ modeloId: 'orbe' }] }, deps);
  confere('depois de registrar a nota 3, o mes vira "ja emitido"', depois.itens[0]?.situacao === 'ja-emitida');

  console.log('\n8b. Rayanne envia o XML do portal (numero lido do arquivo)');
  const { pastaNotas: _semDrive, ...rayanneSemPasta } = rayanne;
  void _semDrive;
  const xmlNota = (n: number, cnpjPrest: string, valor: string, comp: string): string =>
    `<?xml version="1.0" encoding="utf-8"?><NFSe versao="1.02" xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS35394002269314148000105000000000000${n}261200001ABCD"><nNFSe>${n}</nNFSe><emit><CNPJ>${cnpjPrest}</CNPJ></emit><DPS versao="1.02"><infDPS Id="DPS1"><tpAmb>1</tpAmb><dCompet>${comp}</dCompet><prest><CNPJ>${cnpjPrest}</CNPJ></prest><toma><CNPJ>53277567000176</CNPJ><xNome>ORBE VENTURES LTDA</xNome></toma><valores><vServPrest><vServ>${valor}</vServ></vServPrest></valores></infDPS></DPS></infNFSe></NFSe>`;
  const loteR8 = await prepararLote(rayanneSemPasta, { ambiente: 'producao', ano: 2028, mes: 3, emissao: '2028-03-05', itens: [{ modeloId: 'orbe' }] }, deps);
  const orbeR = loteR8.itens[0];
  const n0 = orbeR?.numeroSugerido ?? -1;
  confere('sugere o proximo numero da sequencia', n0 >= 1);
  const { importarNotaDoPortal } = await import('../envio/portal.js');
  let cnpjErrado = false;
  try { importarNotaDoPortal(rayanneSemPasta, { xml: xmlNota(n0, '11222333000181', '5000.00', '2028-03-05'), modeloId: 'orbe' }); } catch { cnpjErrado = true; }
  confere('XML de outro CNPJ e recusado', cnpjErrado);
  const imp = importarNotaDoPortal(rayanneSemPasta, { xml: xmlNota(n0, rayanne.empresa.cnpj, '5000.00', '2028-03-05'), pdf: Buffer.from('%PDF-1.4 teste'), modeloId: 'orbe', esperado: { valor: orbeR?.valor ?? 0, cnpjTomador: orbeR?.cnpj ?? '', competencia: '2028-03' } });
  confere('le o numero e a chave do XML', imp.nNFSe === String(n0) && imp.chave.startsWith('3539400226931414800010500'));
  confere('arquivos com o nome padrao RAYANNE-ORBE_03_2028', imp.arquivoXml.endsWith('RAYANNE-ORBE_03_2028.xml') && (imp.arquivoPdf ?? '').endsWith('RAYANNE-ORBE_03_2028.pdf'));
  confere('sem avisos quando tudo confere', imp.avisos.length === 0);
  let duplicada = false;
  try { importarNotaDoPortal(rayanneSemPasta, { xml: xmlNota(n0 + 1, rayanne.empresa.cnpj, '5000.00', '2028-03-06'), modeloId: 'orbe' }); } catch { duplicada = true; }
  confere('mesmo cliente e mes nao registra duas vezes', duplicada);
  const proxima = await prepararLote(rayanneSemPasta, { ambiente: 'producao', ano: 2028, mes: 4, emissao: '2028-04-05', itens: [{ modeloId: 'orbe' }] }, deps);
  confere('proxima nota sugerida e a seguinte', proxima.itens[0]?.numeroSugerido === n0 + 1);
  const aviso = importarNotaDoPortal(rayanneSemPasta, { xml: xmlNota(n0 + 4, rayanne.empresa.cnpj, '4000.00', '2028-04-05'), modeloId: 'orbe', esperado: { valor: 5000, cnpjTomador: '53277567000176', competencia: '2028-04' } });
  confere('avisa valor e sequencia diferentes', aviso.avisos.length === 2);

  console.log('\n9. Isolamento entre perfis');
  const estL = lerEnvios(pastaEstadoPerfil('leandro')).notas;
  const estR = lerEnvios(pastaEstadoPerfil('rayanne')).notas;
  confere('o estado da Rayanne so tem as notas dela', Object.values(estR).every((n) => n.origem === 'portal'));
  confere('o estado do Leandro nao tem nota do portal', Object.values(estL).every((n) => n.origem === 'api'));
  let clienteAlheio = false;
  try {
    await prepararLote(rayanne, { ambiente: 'treino', ano: 2026, mes: 12, ...data, itens: [{ modeloId: 'esapiens' }] }, deps);
  } catch {
    clienteAlheio = true;
  }
  confere('ela nao enxerga os clientes do Leandro', clienteAlheio);
  let meiCert = false;
  try {
    await prepararLote({ ...rayanne, emissao: { metodo: 'certificado' } }, { ambiente: 'treino', ano: 2026, mes: 12, ...data, itens: [{ modeloId: 'orbe' }] }, deps);
  } catch (erro) {
    meiCert = (erro as Error).message.includes('MEI');
  }
  confere('MEI com certificado e recusado ate a verificacao do DPS de MEI', meiCert);
} finally {
  rmSync(temporario, { recursive: true, force: true });
  for (const c of listar(join('saida', 'envios')).reverse()) if (!antesDoTeste.has(c)) rmSync(c, { recursive: true, force: true });
}

console.log(falhas === 0 ? '\nTODOS OS TESTES PASSARAM.' : `\n${falhas} FALHA(S).`);
process.exitCode = falhas === 0 ? 0 : 1;
