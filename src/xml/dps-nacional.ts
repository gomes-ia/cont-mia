import type { Nota } from '../dominio.js';
import { bloco, dinheiro, tag } from './util.js';

/**
 * DPS do padrao NACIONAL (layout 1.02, de 08/12/2026), montado na mesma ordem
 * do XML que o Emissor Nacional gerou para a NFS-e no 4 (14/12/2026).
 *
 * Aqui nao ha assinatura nem envio: so a montagem. A assinatura (XMLDSig sobre
 * o infDPS) entra na etapa de transmissao pela API.
 */

export const NS_NFSE = 'http://www.sped.fazenda.gov.br/nfse';
export const VERSAO_DPS = '1.02';

export interface ParametrosDps {
  /** 1 = producao, 2 = homologacao (producao restrita) */
  tpAmb: 1 | 2;
  /** data e hora de emissao, com fuso: 2026-12-14T10:08:45-03:00 */
  dhEmi: string;
  /** ate 20 caracteres */
  verAplic: string;
  /** 1 a 4 digitos, ou 5 ate 89999. O portal usa 70000. */
  serie: string;
  /** sequencial da serie, sem zeros a esquerda, ate 15 digitos */
  nDPS: number;
  prestador: {
    cnpj: string;
    codigoMunicipio: number;
    fone?: string | undefined;
    email?: string | undefined;
  };
}

/** Horario de Brasilia (fixo -03:00, sem horario de verao desde 2019). */
export function dhEmiBrasilia(agora: Date = new Date()): string {
  const brt = new Date(agora.getTime() - 3 * 3600 * 1000);
  return `${brt.toISOString().slice(0, 19)}-03:00`;
}

/** Id do infDPS: "DPS" + municipio(7) + tipo de inscricao(1) + CNPJ(14) + serie(5) + numero(15) = 45 caracteres. */
export function idDps(codigoMunicipio: number, cnpj: string, serie: string, nDPS: number): string {
  return (
    'DPS' +
    String(codigoMunicipio).padStart(7, '0') +
    '2' + // 2 = CNPJ (1 = CPF)
    cnpj.padStart(14, '0') +
    serie.padStart(5, '0') +
    String(nDPS).padStart(15, '0')
  );
}

function documento(doc: string | undefined): string {
  const d = (doc ?? '').replace(/[^0-9]/g, '');
  if (d.length === 14) return tag('CNPJ', d);
  if (d.length === 11) return tag('CPF', d);
  return '';
}

export function montarDps(nota: Nota, p: ParametrosDps): { xml: string; id: string } {
  const s = nota.servico;
  const t = nota.tomador;
  const n = nota.nacional;
  const e = t.endereco;
  const id = idDps(p.prestador.codigoMunicipio, p.prestador.cnpj, p.serie, p.nDPS);

  // tpRetISSQN: 1 = nao retido, 2 = retido pelo tomador, 3 = retido pelo intermediario
  const retencao = s.issRetido === 1 ? (s.responsavelRetencao === 2 ? 3 : 2) : 1;

  const prest = bloco('prest', [
    tag('CNPJ', p.prestador.cnpj),
    tag('fone', p.prestador.fone),
    tag('email', p.prestador.email),
    bloco('regTrib', [
      tag('opSimpNac', 3), // 3 = optante, ME/EPP
      tag('regApTribSN', 1), // 1 = tributos federais e municipal pelo Simples Nacional
      tag('regEspTrib', 0), // 0 = nenhum
    ]),
  ]);

  const toma = bloco('toma', [
    documento(t.cpfCnpj),
    tag('xNome', t.razaoSocial),
    e === undefined
      ? ''
      : bloco('end', [
          bloco('endNac', [tag('cMun', e.codigoMunicipio), tag('CEP', e.cep)]),
          tag('xLgr', e.endereco),
          tag('nro', e.numero),
          tag('xCpl', e.complemento),
          tag('xBairro', e.bairro),
        ]),
    tag('fone', t.contato?.telefone?.replace(/[^0-9]/g, '')),
    tag('email', t.contato?.email),
  ]);

  const serv = bloco('serv', [
    bloco('locPrest', [tag('cLocPrestacao', s.codigoMunicipio)]),
    bloco('cServ', [
      tag('cTribNac', (s.codigoTributacaoMunicipio ?? '').replace(/[^0-9]/g, '')),
      tag('cNBS', n?.nbs),
      tag('xDescServ', s.discriminacao),
    ]),
  ]);

  const v = n?.valorAproximadoTributos;
  const totTrib = bloco('totTrib', [
    v === undefined
      ? tag('indTotTrib', 0) // 0 = nao informar estimativa (Decreto 8.264/2014)
      : bloco('vTotTrib', [
          tag('vTotTribFed', dinheiro(v.federal)),
          tag('vTotTribEst', dinheiro(v.estadual)),
          tag('vTotTribMun', dinheiro(v.municipal)),
        ]),
  ]);

  const valores = bloco('valores', [
    bloco('vServPrest', [tag('vServ', dinheiro(s.valorServicos))]),
    bloco('trib', [
      bloco('tribMun', [tag('tribISSQN', 1), tag('tpRetISSQN', retencao)]),
      totTrib,
    ]),
  ]);

  const ibscbs =
    n?.codigoIndicadorOperacao !== undefined && n.cst !== undefined && n.classificacaoTributaria !== undefined
      ? bloco('IBSCBS', [
          tag('indFinal', 0), // 0 = nao e consumidor final
          tag('cIndOp', n.codigoIndicadorOperacao),
          bloco('valores', [bloco('trib', [tag('CST', n.cst), tag('cClassTrib', n.classificacaoTributaria)])]),
        ])
      : '';

  const infDps =
    `<infDPS Id="${id}">` +
    tag('tpAmb', p.tpAmb) +
    tag('dhEmi', p.dhEmi) +
    tag('verAplic', p.verAplic) +
    tag('serie', p.serie) +
    tag('nDPS', p.nDPS) +
    tag('dCompet', nota.competencia) +
    tag('tpEmit', 1) + // 1 = emitida pelo prestador
    tag('finNFSe', 0) + // 0 = NFS-e regular
    tag('cLocEmi', p.prestador.codigoMunicipio) +
    prest +
    toma +
    tag('indDest', 0) + // 0 = o destinatario e o proprio adquirente
    serv +
    valores +
    ibscbs +
    `</infDPS>`;

  return { xml: `<DPS versao="${VERSAO_DPS}" xmlns="${NS_NFSE}">${infDps}</DPS>`, id };
}
