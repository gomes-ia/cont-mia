/** Nomes para exibir; municipio desconhecido cai no codigo IBGE. */
const MUNICIPIOS: Record<number, string> = {
  3506003: 'Bauru/SP',
  3539400: 'Piratininga/SP',
};

export function nomeDoMunicipio(codigoIbge: number | undefined): string {
  if (codigoIbge === undefined) return '';
  return MUNICIPIOS[codigoIbge] ?? `IBGE ${codigoIbge}`;
}
