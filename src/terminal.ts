import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { Readable } from 'node:stream';

export interface OpcoesPergunta {
  /** esconde o que for digitado, imprimindo '*' */
  oculto?: boolean;
  entrada?: Readable;
  saida?: NodeJS.WritableStream;
}

/**
 * Pergunta no terminal. Com `oculto`, a digitacao vira '*' — o readline nao
 * mascara sozinho, entao a saida passa por um Writable que engole o eco.
 *
 * As streams sao injetaveis para permitir teste automatizado.
 */
export async function perguntar(texto: string, opcoes: OpcoesPergunta = {}): Promise<string> {
  const entrada = opcoes.entrada ?? process.stdin;
  const saida = opcoes.saida ?? process.stdout;
  const oculto = opcoes.oculto ?? false;

  let silenciar = false;
  const filtro = new Writable({
    write(pedaco: Buffer | string, codificacao, callback): void {
      if (silenciar) {
        // Um '*' por caractere digitado; sequencias de controle (ESC ...) e
        // teclas de edicao nao ecoam nada.
        const texto = pedaco.toString();
        const ehControle = texto.startsWith('\u001b') || texto === '\r' || texto === '\n';
        if (!ehControle) saida.write('*');
      } else {
        saida.write(pedaco as never, codificacao as never);
      }
      callback();
    },
  });

  const leitor = createInterface({ input: entrada, output: filtro, terminal: true });
  try {
    // O prompt precisa passar pelo readline: com terminal:true ele redesenha a
    // linha a cada tecla e apagaria qualquer texto escrito por fora.
    const promessa = leitor.question(texto);
    silenciar = oculto; // question() ja emitiu o prompt de forma sincrona
    const resposta = await promessa;
    silenciar = false;
    if (oculto) saida.write('\n');
    return resposta.trim();
  } finally {
    silenciar = false;
    leitor.close();
  }
}

/** Pergunta com valor padrao: Enter aceita o que esta entre colchetes. */
export async function perguntarComPadrao(
  rotulo: string,
  padrao: string,
  opcoes: OpcoesPergunta = {},
): Promise<string> {
  const resposta = await perguntar(`  ${rotulo} [${padrao}]: `, opcoes);
  return resposta === '' ? padrao : resposta;
}

export function exigirTerminalInterativo(): void {
  if (process.stdin.isTTY !== true) {
    throw new Error(
      'Sem terminal interativo. Rode este comando direto no seu terminal (PowerShell).',
    );
  }
}
