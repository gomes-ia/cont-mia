import { definirSenha } from '../painel/acesso.js';
import { carregarPerfil } from '../perfis.js';
import { perguntar } from '../terminal.js';

/**
 * Define a senha de acesso pela rede de um usuario (PAINEL_REDE=1). A senha e digitada aqui no
 * terminal (nao aparece na tela) e fica so como hash em dados/perfis/<id>/acesso.json.
 *   npm run senha -- rayanne
 */
const id = process.argv[2];
if (id === undefined) {
  console.error('uso: npm run senha -- <perfil>   (ex.: npm run senha -- rayanne)');
  process.exit(1);
}
const perfil = carregarPerfil(id);
if (perfil.emissao.metodo === 'certificado') {
  console.error('Este perfil emite com certificado digital: ele so funciona na maquina do titular, sem acesso pela rede.');
  process.exit(1);
}
const a = await perguntar(`Nova senha de ${perfil.nome} (min. 8 caracteres): `, { oculto: true });
const b = await perguntar('Repita a senha: ', { oculto: true });
if (a !== b) {
  console.error('As senhas nao conferem. Nada foi salvo.');
  process.exit(1);
}
definirSenha(id, a);
console.log(`Senha de ${perfil.nome} salva.`);
