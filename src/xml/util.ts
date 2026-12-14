/** Utilitarios de montagem de XML sem dependencia externa. */

export function escapar(valor: string): string {
  return valor
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Monta <Tag>valor</Tag>. Retorna '' quando o valor e undefined/null/''. */
export function tag(nome: string, valor: string | number | undefined | null): string {
  if (valor === undefined || valor === null) return '';
  const texto = typeof valor === 'number' ? String(valor) : valor.trim();
  if (texto === '') return '';
  return `<${nome}>${escapar(texto)}</${nome}>`;
}

/** Monta <Tag>...filhos...</Tag>. Retorna '' quando todos os filhos sao vazios. */
export function bloco(nome: string, filhos: string[]): string {
  const conteudo = filhos.filter((f) => f !== '').join('');
  if (conteudo === '') return '';
  return `<${nome}>${conteudo}</${nome}>`;
}

/** ABRASF usa ponto decimal e 2 casas para valores monetarios. */
export function dinheiro(valor: number | undefined): string | undefined {
  if (valor === undefined) return undefined;
  return valor.toFixed(2);
}

/** Aliquota em fracao decimal, ex: 0.02 => "0.0200" */
export function aliquota(valor: number | undefined): string | undefined {
  if (valor === undefined) return undefined;
  return valor.toFixed(4);
}

/** CPF/CNPJ vira <Cpf> ou <Cnpj> conforme o tamanho. */
export function cpfCnpj(documento: string | undefined): string {
  if (!documento) return '';
  const digitos = documento.replace(/\D/g, '');
  if (digitos.length === 11) return bloco('CpfCnpj', [tag('Cpf', digitos)]);
  return bloco('CpfCnpj', [tag('Cnpj', digitos)]);
}

/** Id do XMLDSig: precisa comecar com letra e nao ter caracteres estranhos. */
export function idRps(serie: string, numero: number): string {
  const serieLimpa = serie.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'A';
  return `RPS${serieLimpa}${numero}`;
}

export function removerDeclaracaoXml(xml: string): string {
  return xml.replace(/^\s*<\?xml[^?]*\?>\s*/i, '');
}
