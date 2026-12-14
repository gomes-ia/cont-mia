import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Leitor minimo de .xlsx (sem dependencias): descompacta, le as strings compartilhadas e as
 * linhas de cada planilha. Serve para consultar os anexos oficiais (NBS, INDOP).
 *
 * uso: npm run ler-xlsx -- arquivo.xlsx [filtro1 filtro2 ...]
 *      sem filtro: lista as abas e as 8 primeiras linhas de cada uma;
 *      com filtros: mostra so as linhas que contem TODOS os filtros (sem diferenciar maiusculas).
 */

/** Descompacta um .zip (xlsx e zip) numa pasta temporaria, so com o modulo zlib do Node. */
function descompactar(arquivo: string): string {
  const pasta = mkdtempSync(join(tmpdir(), 'xlsx-'));
  const zip = readFileSync(arquivo);

  // fim do diretorio central (assinatura 0x06054b50), procurado de tras para frente
  let fimDiretorio = -1;
  for (let i = zip.length - 22; i >= 0; i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      fimDiretorio = i;
      break;
    }
  }
  if (fimDiretorio < 0) throw new Error('arquivo nao parece um zip/xlsx');

  const total = zip.readUInt16LE(fimDiretorio + 10);
  let pos = zip.readUInt32LE(fimDiretorio + 16);
  for (let n = 0; n < total; n += 1) {
    if (zip.readUInt32LE(pos) !== 0x02014b50) break;
    const metodo = zip.readUInt16LE(pos + 10);
    const tamanhoComprimido = zip.readUInt32LE(pos + 20);
    const tamanhoNome = zip.readUInt16LE(pos + 28);
    const tamanhoExtra = zip.readUInt16LE(pos + 30);
    const tamanhoComentario = zip.readUInt16LE(pos + 32);
    const deslocamentoLocal = zip.readUInt32LE(pos + 42);
    const nome = zip.subarray(pos + 46, pos + 46 + tamanhoNome).toString('utf8');
    pos += 46 + tamanhoNome + tamanhoExtra + tamanhoComentario;
    if (nome.endsWith('/')) continue;

    const nomeLocal = zip.readUInt16LE(deslocamentoLocal + 26);
    const extraLocal = zip.readUInt16LE(deslocamentoLocal + 28);
    const inicio = deslocamentoLocal + 30 + nomeLocal + extraLocal;
    const dados = zip.subarray(inicio, inicio + tamanhoComprimido);
    const conteudo = metodo === 0 ? dados : inflateRawSync(dados);

    const destino = join(pasta, ...nome.split('/'));
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, conteudo);
  }
  return pasta;
}

function decodificar(texto: string): string {
  return texto
    .split('&lt;').join('<').split('&gt;').join('>').split('&quot;').join('"').split('&apos;').join("'")
    .split('&amp;').join('&');
}

function textosCompartilhados(pasta: string): string[] {
  let xml: string;
  try {
    xml = readFileSync(join(pasta, 'xl', 'sharedStrings.xml'), 'utf8');
  } catch {
    return [];
  }
  const saida: string[] = [];
  for (const si of xml.split('<si>').slice(1)) {
    const corpo = si.split('</si>')[0] ?? '';
    let texto = '';
    let resto = corpo;
    while (true) {
      const ini = resto.indexOf('<t');
      if (ini < 0) break;
      const abre = resto.indexOf('>', ini) + 1;
      const fecha = resto.indexOf('</t>', abre);
      texto += resto.slice(abre, fecha);
      resto = resto.slice(fecha + 4);
    }
    saida.push(decodificar(texto));
  }
  return saida;
}

function linhasDaPlanilha(xml: string, textos: string[]): string[][] {
  const linhas: string[][] = [];
  for (const linha of xml.split('<row').slice(1)) {
    const celulas: string[] = [];
    for (const c of linha.split('<c ').slice(1)) {
      const cabecalho = c.slice(0, c.indexOf('>'));
      const tipoS = cabecalho.includes('t="s"');
      const tipoStr = cabecalho.includes('t="inlineStr"');
      let valor = '';
      if (tipoStr) {
        const ini = c.indexOf('<t');
        if (ini >= 0) valor = decodificar(c.slice(c.indexOf('>', ini) + 1, c.indexOf('</t>', ini)));
      } else {
        const ini = c.indexOf('<v>');
        if (ini >= 0) {
          const bruto = c.slice(ini + 3, c.indexOf('</v>', ini));
          valor = tipoS ? (textos[Number(bruto)] ?? '') : bruto;
        }
      }
      celulas.push(valor.replace(/\s+/g, ' ').trim());
    }
    if (celulas.some((v) => v !== '')) linhas.push(celulas);
  }
  return linhas;
}

const [arquivo, ...filtros] = process.argv.slice(2);
if (arquivo === undefined) {
  console.error('informe o arquivo .xlsx');
  process.exit(1);
}

const pasta = descompactar(arquivo);
try {
  const textos = textosCompartilhados(pasta);
  const planilhas = readdirSync(join(pasta, 'xl', 'worksheets')).filter((n) => n.endsWith('.xml')).sort();
  for (const nome of planilhas) {
    const linhas = linhasDaPlanilha(readFileSync(join(pasta, 'xl', 'worksheets', nome), 'utf8'), textos);
    console.log(`\n=== ${nome} (${linhas.length} linhas) ===`);
    if (filtros.length === 0) {
      for (const l of linhas.slice(0, 8)) console.log('  ' + l.join(' | ').slice(0, 220));
    } else {
      const quero = filtros.map((f) => f.toLowerCase());
      const achadas = linhas.filter((l) => {
        const t = l.join(' | ').toLowerCase();
        return quero.every((f) => t.includes(f));
      });
      for (const l of achadas.slice(0, 40)) console.log('  ' + l.join(' | ').slice(0, 300));
      console.log(`  (${achadas.length} linha(s) encontradas)`);
    }
  }
} finally {
  rmSync(pasta, { recursive: true, force: true });
}
