import { config } from './config.js';
import { exigirTerminalInterativo, perguntar } from './terminal.js';

export interface Credenciais {
  usuario: string;
  senha: string;
}

/**
 * Credenciais do ISSWeb: usa o .env quando preenchido, senao pergunta no
 * terminal. `--perguntar` forca a pergunta mesmo com .env preenchido.
 *
 * A senha fica so em memoria durante a execucao — nada e gravado em disco.
 */
export async function obterCredenciais(forcarPergunta = false): Promise<Credenciais> {
  const doEnv =
    config.NFSE_WS_USUARIO !== undefined && config.NFSE_WS_SENHA !== undefined
      ? { usuario: config.NFSE_WS_USUARIO, senha: config.NFSE_WS_SENHA }
      : undefined;

  if (doEnv !== undefined && !forcarPergunta) {
    console.log(`Usuario:   ${doEnv.usuario} (do .env)`);
    return doEnv;
  }

  exigirTerminalInterativo();

  console.log('\nCredenciais do ISSWeb (nao sao gravadas em lugar nenhum):');
  const usuario = await perguntar('  Usuario: ');
  if (usuario === '') throw new Error('Usuario vazio — operacao cancelada.');
  const senha = await perguntar('  Senha:   ', { oculto: true });
  if (senha === '') throw new Error('Senha vazia — operacao cancelada.');

  return { usuario, senha };
}

export { perguntar } from './terminal.js';
