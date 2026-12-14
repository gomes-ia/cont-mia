import { nomeDoMunicipio } from './municipios.js';
import type { NotaGerada } from './modelos.js';

const brl = (v: number): string =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const dataBr = (iso: string): string => iso.split('-').reverse().join('/');

function linha(rotulo: string, valor: string | number | undefined): string {
  if (valor === undefined || valor === '') return '';
  return `  ${rotulo.padEnd(28)} ${valor}\n`;
}

/**
 * Ficha de preenchimento do portal: campos na MESMA ordem da tela do ISSWeb,
 * para copiar e colar sem procurar. Enquanto o webservice nao estiver liberado,
 * este e o caminho de emissao.
 */
export function fichaPortal(gerada: NotaGerada): string {
  const { nota, modelo } = gerada;
  const t = nota.tomador;
  const s = nota.servico;

  return (
    `${'='.repeat(66)}\n` +
    `NFS-e — ${modelo.descricao}\n` +
    `${'='.repeat(66)}\n\n` +
    `COMPETENCIA DA NOTA\n` +
    linha('Data da Emissao', dataBr(nota.dataEmissao)) +
    linha('Competencia', dataBr(nota.competencia)) +
    `\nTOMADOR DE SERVICOS\n` +
    linha('Tipo', t.cpfCnpj !== undefined && t.cpfCnpj.length === 14 ? 'Juridica' : 'Fisica') +
    linha('CNPJ/CPF', t.cpfCnpj) +
    linha('Razao Social', t.razaoSocial) +
    linha('Insc. Municipal', t.inscricaoMunicipal) +
    linha('CEP', t.endereco?.cep) +
    linha('Logradouro', t.endereco?.endereco) +
    linha('Numero', t.endereco?.numero) +
    linha('Complemento', t.endereco?.complemento) +
    linha('Bairro', t.endereco?.bairro) +
    linha('Estado', t.endereco?.uf) +
    linha('Cidade (IBGE)', t.endereco?.codigoMunicipio) +
    linha('Telefone', t.contato?.telefone) +
    linha('E-mail', t.contato?.email) +
    `\nTRIBUTACAO DOS SERVICOS PRESTADOS\n` +
    linha('Servico/Atividade', s.codigoTributacaoMunicipio) +
    linha('NBS', nota.nacional?.nbs) +
    linha('Cod. Indicador da Operacao', nota.nacional?.codigoIndicadorOperacao) +
    linha('Classificacao Tributaria', nota.nacional?.classificacaoTributaria) +
    linha('Cod. Situacao Tributaria', nota.nacional?.cst) +
    linha('Imposto Retido?', s.issRetido === 1 ? 'Sim' : 'Nao') +
    linha(
      'Responsavel pela Retencao',
      s.issRetido === 1 ? (s.responsavelRetencao === 2 ? 'Intermediario' : 'Tomador') : undefined,
    ) +
    linha('Local da Prestacao (IBGE)', s.codigoMunicipio) +
    linha('Aliquota (%)', s.aliquota === undefined ? undefined : brl(s.aliquota * 100)) +
    `\nDISCRIMINACAO DOS SERVICOS\n` +
    linha('Descricao do Item', s.discriminacao) +
    linha('Un. Med.', modelo.servico.unidade) +
    linha('Qtde', brl(modelo.servico.quantidade)) +
    linha('Vlr. Unit.', brl(modelo.servico.valorUnitario)) +
    linha('Total', brl(gerada.valorServicos)) +
    `\nCONFERENCIA (o Resumo do portal deve mostrar isto)\n` +
    linha('Valor do Servico', brl(gerada.valorServicos)) +
    linha('Valor do ISS', brl(gerada.valorIss)) +
    linha('Valor Liquido', brl(gerada.valorLiquido)) +
    `\n`
  );
}

/**
 * Ficha de cobranca para lancar no app do Nubank PJ (que nao tem API publica
 * de boleto — ver README). Tudo que o app pede, na ordem.
 */
export function fichaCobranca(gerada: NotaGerada): string {
  const t = gerada.nota.tomador;
  return (
    `BOLETO — ${t.razaoSocial}\n` +
    linha('Pagador (CNPJ)', t.cpfCnpj) +
    linha('Valor', `R$ ${brl(gerada.valorLiquido)}`) +
    linha('Vencimento', dataBr(gerada.vencimento)) +
    linha('Descricao', gerada.nota.servico.discriminacao) +
    linha('Observacao', gerada.modelo.cobranca?.observacao) +
    (gerada.nota.servico.issRetido === 1
      ? `  ${'ATENCAO'.padEnd(28)} ISS retido: cobrar o liquido (R$ ${brl(gerada.valorLiquido)}), nao o bruto\n`
      : '') +
    `\n`
  );
}

const cnpjFormatado = (doc: string | undefined): string => {
  const d = (doc ?? '').replace(/[^0-9]/g, '');
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length !== 14) return d;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
};

/** 170201 -> 17.02.01 */
const codigoPontuado = (codigo: string | undefined): string => {
  const d = (codigo ?? '').replace(/[^0-9]/g, '');
  return d.length === 6 ? `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}` : d;
};

export type RegimeFicha = 'simples' | 'mei';

/**
 * Ficha para o EMISSOR NACIONAL (nfse.gov.br/EmissorNacional), na ordem das telas do portal.
 * Serve ao Simples (ME/EPP) e ao MEI, que se diferenciam no prestador e nos valores
 * aproximados de tributos (o MEI nao informa).
 */
export function fichaEmissorNacional(gerada: NotaGerada, regime: RegimeFicha = 'simples'): string {
  const { nota, modelo } = gerada;
  const t = nota.tomador;
  const s = nota.servico;
  const n = nota.nacional;
  const mei = regime === 'mei';
  const aprox = n?.valorAproximadoTributos;

  return (
    `${'='.repeat(66)}\n` +
    `NFS-e (Emissor Nacional) — ${modelo.descricao}\n` +
    `${'='.repeat(66)}\n` +
    `  Producao:  https://www.nfse.gov.br/EmissorNacional\n` +
    `  Treino:    https://www.producaorestrita.nfse.gov.br/EmissorNacional (sem valor fiscal)\n\n` +
    `1. COMPETENCIA\n` +
    linha('Data de competencia', `${dataBr(nota.competencia)} (a data da emissao)`) +
    linha('Preencher IBS/CBS?', 'Sim') +
    linha('Emitir como', 'Prestador/Fornecedor') +
    linha('Informar serie e numero da DPS', 'NAO (deixe desmarcado)') +
    `\n2. PRESTADOR (ja vem do seu login; so conferir)\n` +
    (mei
      ? linha('Simples Nacional', 'Optante - Microempreendedor Individual') +
        linha('Regime de apuracao (SN)', 'nao se aplica ao MEI')
      : linha('Simples Nacional', 'Optante - Microempresa ou Empresa de Pequeno Porte') +
        linha('Regime de apuracao (SN)', '1a opcao: tributos federais e municipal pelo Simples')) +
    linha('Regime especial de tributacao', 'Nenhum') +
    linha('Compra governamental?', 'Nao') +
    `\n3. TOMADOR\n` +
    linha('Localizacao', 'Brasil') +
    linha(t.cpfCnpj !== undefined && t.cpfCnpj.length === 11 ? 'CPF' : 'CNPJ', cnpjFormatado(t.cpfCnpj)) +
    linha('Razao Social', t.razaoSocial) +
    linha('CEP', t.endereco?.cep) +
    linha('Logradouro', t.endereco?.endereco) +
    linha('Numero', t.endereco?.numero) +
    linha('Bairro', t.endereco?.bairro) +
    linha('Municipio', nomeDoMunicipio(t.endereco?.codigoMunicipio)) +
    linha('E-mail', t.contato?.email) +
    `\n4. INTERMEDIARIO / DESTINATARIO\n` +
    linha('Intermediario', 'Nao') +
    linha('Destinatario do servico', 'Sim, e o proprio tomador') +
    `\n5. SERVICO\n` +
    linha('Local da prestacao', nomeDoMunicipio(s.codigoMunicipio)) +
    linha('Codigo de tributacao nacional', codigoPontuado(s.codigoTributacaoMunicipio)) +
    linha('Imunidade/exportacao/nao incidencia?', 'Nao') +
    linha('NBS', n?.nbs) +
    linha('Cod. Situacao Tributaria (CST)', n?.cst) +
    linha('Classificacao tributaria', n?.classificacaoTributaria) +
    linha('Indicador da operacao (cIndOp)', n?.codigoIndicadorOperacao) +
    linha('Descricao do servico', s.discriminacao) +
    `\n6. VALORES E TRIBUTACAO MUNICIPAL\n` +
    linha('Valor do servico', `R$ ${brl(gerada.valorServicos)}`) +
    linha('ISSQN', 'Operacao tributavel') +
    linha('Suspensao da exigibilidade', 'Nao') +
    linha('Retencao do ISSQN', 'NAO retido  <- confira antes de emitir') +
    linha('Beneficio municipal?', 'Nao') +
    `  (aliquota e base de calculo: o portal deixa em branco)\n` +
    `\n7. OUTROS TRIBUTOS\n` +
    linha('Ajuste da base de calculo?', 'Nao') +
    linha('PIS/COFINS, IRRF, retencoes', 'EM BRANCO (o portal mantem "Selecione...")') +
    `\n8. VALOR APROXIMADO DOS TRIBUTOS\n` +
    (mei || aprox === undefined
      ? `  O MEI nao informou valores nas notas anteriores. Se o portal pedir uma opcao,\n  escolha a de nao informar estimativa; se travar, me mande o print.\n`
      : linha('Opcao', 'Preencher os valores monetarios') +
        linha('Federal', brl(aprox.federal)) +
        linha('Estadual', brl(aprox.estadual)) +
        linha('Municipal', brl(aprox.municipal))) +
    `\nCONFERENCIA\n` +
    linha('Valor do servico', brl(gerada.valorServicos)) +
    linha('Valor liquido', brl(gerada.valorLiquido)) +
    `\n`
  );
}

/** Dados estruturados da nota para a TELA (visualizador). Nao e o DANFSe oficial. */
export interface PreviaNota {
  competencia: string;
  emissao: string;
  vencimento: string;
  prestador: { razaoSocial: string; fantasia?: string; cnpj: string; municipio: string; regime: string; fone?: string; email?: string };
  tomador: { nome: string; doc: string; tipoDoc: string; endereco?: string; email?: string };
  servico: { codigoTributacao: string; nbs?: string; descricao: string; local: string };
  valores: { servico: number; liquido: number; issRetido: boolean; aprox?: { federal: number; estadual: number; municipal: number } };
  ibscbs?: { indicadorOperacao?: string; cst?: string; classificacao?: string };
}

export function previaDaNota(
  gerada: NotaGerada,
  empresa: { cnpj: string; razaoSocial: string; nomeFantasia?: string; regime: 'simples' | 'mei'; municipio: string; fone?: string; email?: string },
): PreviaNota {
  const { nota } = gerada;
  const t = nota.tomador;
  const s = nota.servico;
  const n = nota.nacional;
  const e = t.endereco;
  const endereco =
    e === undefined
      ? undefined
      : `${e.endereco}, ${e.numero} - ${e.bairro} - ${nomeDoMunicipio(e.codigoMunicipio)} - CEP ${e.cep}`;
  const aprox = empresa.regime === 'mei' ? undefined : n?.valorAproximadoTributos;
  return {
    competencia: nota.competencia,
    emissao: nota.dataEmissao,
    vencimento: gerada.vencimento,
    prestador: {
      razaoSocial: empresa.razaoSocial,
      ...(empresa.nomeFantasia !== undefined ? { fantasia: empresa.nomeFantasia } : {}),
      cnpj: cnpjFormatado(empresa.cnpj),
      municipio: empresa.municipio,
      regime: empresa.regime === 'mei' ? 'Microempreendedor Individual (MEI)' : 'Simples Nacional - ME/EPP',
      ...(empresa.fone !== undefined && empresa.fone !== '' ? { fone: empresa.fone } : {}),
      ...(empresa.email !== undefined && empresa.email !== '' ? { email: empresa.email } : {}),
    },
    tomador: {
      nome: t.razaoSocial,
      doc: cnpjFormatado(t.cpfCnpj),
      tipoDoc: (t.cpfCnpj ?? '').replace(/[^0-9]/g, '').length === 11 ? 'CPF' : 'CNPJ',
      ...(endereco !== undefined ? { endereco } : {}),
      ...(t.contato?.email !== undefined ? { email: t.contato.email } : {}),
    },
    servico: {
      codigoTributacao: codigoPontuado(s.codigoTributacaoMunicipio),
      ...(n?.nbs !== undefined ? { nbs: n.nbs } : {}),
      descricao: s.discriminacao,
      local: nomeDoMunicipio(s.codigoMunicipio),
    },
    valores: {
      servico: gerada.valorServicos,
      liquido: gerada.valorLiquido,
      issRetido: s.issRetido === 1,
      ...(aprox !== undefined ? { aprox } : {}),
    },
    ...(n !== undefined ? { ibscbs: { indicadorOperacao: n.codigoIndicadorOperacao, cst: n.cst, classificacao: n.classificacaoTributaria } } : {}),
  };
}
