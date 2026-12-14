import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PASTA = 'saida';

function marcaTempo(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** Salva um artefato em saida/ e devolve o caminho. Tudo fica auditavel. */
export function salvar(nome: string, conteudo: string): string {
  mkdirSync(PASTA, { recursive: true });
  const caminho = join(PASTA, `${marcaTempo()}_${nome}`);
  writeFileSync(caminho, conteudo, 'utf8');
  return caminho;
}
