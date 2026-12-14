import { readFileSync } from 'node:fs';
import { carregarTodosModelos } from '../modelos.js';
import { importarNotaDoPortal, lerNfseXml } from '../envio/portal.js';
import { carregarPerfil } from '../perfis.js';

/**
 * Importa uma nota que ja foi emitida no portal (XML, e PDF se houver) para o historico de um perfil,
 * SEM copiar arquivos: o registro aponta para onde eles ja estao.
 *   npm run importar-nota -- rayanne "caminho\nota.xml" ["caminho\nota.pdf"]
 */
const [id, xmlCaminho, pdfCaminho] = process.argv.slice(2);
if (id === undefined || xmlCaminho === undefined) {
  console.error('uso: npm run importar-nota -- <perfil> <arquivo.xml> [arquivo.pdf]');
  process.exit(1);
}
const perfil = carregarPerfil(id);
const xml = readFileSync(xmlCaminho, 'utf8');
const nota = lerNfseXml(xml);
const cliente = carregarTodosModelos(perfil.id).find((m) => m.tomador.cpfCnpj === nota.tomaCnpj);
if (cliente === undefined) {
  console.error(`Nenhum cliente de ${perfil.nome} tem o CNPJ ${nota.tomaCnpj} (${nota.tomaNome}). Cadastre o cliente primeiro.`);
  process.exit(1);
}
const r = importarNotaDoPortal(perfil, { xml, modeloId: cliente.id, copiar: { xml: xmlCaminho, ...(pdfCaminho !== undefined ? { pdf: pdfCaminho } : {}) } });
console.log(`Registrada: NFS-e ${r.nNFSe} de ${nota.competencia} (${nota.tomaNome}, R$ ${nota.valor.toFixed(2)}).`);
for (const a of r.avisos) console.log(`  aviso: ${a}`);
