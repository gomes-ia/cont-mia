import { execFile } from 'node:child_process';
import { join } from 'node:path';

const SCRIPT = join('windows', 'certificado.ps1');

function ambienteLimpo(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.PSModulePath;
  return env;
}

export interface InfoWindows {
  subject: string;
  issuer: string;
  thumbprint: string;
  notBefore: string;
  notAfter: string;
  cnpj: string | null;
  provedor: string;
  bits: number;
  exportavel: boolean;
  ehToken: boolean;
  keyUsage: string;
  eku: string[];
  cadeiaOk: boolean;
  cadeiaStatus: string[];
  cadeiaTotal: number;
  /** certificado publico, DER em base64 */
  pem: string;
}

export interface ItemListado {
  titular: string;
  validoAte: string;
  thumbprint: string;
  provedor: string;
  exportavel: boolean;
}

/**
 * Chama o script do Windows PowerShell (5.1, com .NET Framework completo: o
 * SignedXml e o provedor SafeSign dos tokens funcionam la). O Node nunca ve a
 * chave privada; o PIN e pedido pelo proprio Windows.
 */
export function executarPs(args: string[], timeoutMs = 600_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
        // O PSModulePath do PowerShell 7 quebra o Windows PowerShell 5.1 (some a unidade Cert:).
        env: ambienteLimpo(),
      },
      (erro, stdout, stderr) => {
        const texto = String(stdout).trim();
        try {
          const json = JSON.parse(texto) as { erro?: string };
          if (json !== null && typeof json === 'object' && 'erro' in json && json.erro !== undefined) {
            reject(new Error(json.erro));
            return;
          }
          resolve(json);
        } catch {
          const detalhe = String(stderr).trim() || texto || erro?.message || 'sem resposta';
          reject(new Error(`resposta inesperada do PowerShell: ${detalhe.slice(0, 400)}`));
        }
      },
    );
  });
}

export async function listarCertificados(): Promise<ItemListado[]> {
  const r = await executarPs(['-Acao', 'listar']);
  return Array.isArray(r) ? (r as ItemListado[]) : [r as ItemListado];
}

export async function inspecionarWindows(escolha: { cnpj?: string; thumbprint?: string }): Promise<InfoWindows> {
  const args = ['-Acao', 'inspecionar'];
  if (escolha.thumbprint !== undefined) args.push('-Thumbprint', escolha.thumbprint);
  else if (escolha.cnpj !== undefined) args.push('-Cnpj', escolha.cnpj);
  return (await executarPs(args)) as InfoWindows;
}

/** Assina o infDPS de um arquivo XML. Se a chave estiver num token, o Windows pede o PIN. */
export async function assinarNoWindows(opcoes: {
  entrada: string;
  saida: string;
  algoritmo: 'sha256' | 'sha1';
  thumbprint: string;
}): Promise<void> {
  await executarPs([
    '-Acao', 'assinar',
    '-Thumbprint', opcoes.thumbprint,
    '-Entrada', opcoes.entrada,
    '-Saida', opcoes.saida,
    '-Algoritmo', opcoes.algoritmo,
  ]);
}

/** Certificado publico (DER base64) para o formato PEM que o verificador local usa. */
export function derParaPem(derBase64: string): string {
  const linhas = derBase64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${linhas.join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** Assina varios DPS de uma vez, abrindo a chave uma so vez (um unico PIN, se o token permitir). */
export async function assinarLoteNoWindows(opcoes: {
  itens: Array<{ entrada: string; saida: string }>;
  algoritmo: 'sha256' | 'sha1';
  thumbprint: string;
  arquivoLote: string;
}): Promise<Array<{ entrada: string; saida?: string; ok: boolean; erro?: string }>> {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(opcoes.arquivoLote, JSON.stringify(opcoes.itens), 'utf8');
  const r = await executarPs([
    '-Acao', 'assinar-lote',
    '-Thumbprint', opcoes.thumbprint,
    '-Lote', opcoes.arquivoLote,
    '-Algoritmo', opcoes.algoritmo,
  ]);
  return Array.isArray(r) ? (r as Array<{ entrada: string; saida?: string; ok: boolean; erro?: string }>) : [r as { entrada: string; ok: boolean }];
}

/**
 * Executa os pedidos HTTPS com o certificado de cliente do Windows (windows/enviar.ps1).
 * O PIN e pedido no handshake. O resultado vem linha a linha num arquivo, gravado a medida
 * que cada resposta chega: se o processo cair no meio, o que ja foi enviado nao se perde.
 */
export function executarEnvioNoWindows(opcoes: {
  arquivoPedidos: string;
  arquivoSaida: string;
  thumbprint: string;
  timeoutMs?: number;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join('windows', 'enviar.ps1'),
        '-Pedidos', opcoes.arquivoPedidos,
        '-Saida', opcoes.arquivoSaida,
        '-Thumbprint', opcoes.thumbprint,
      ],
      { timeout: opcoes.timeoutMs ?? 900_000, maxBuffer: 10 * 1024 * 1024, encoding: 'utf8', env: ambienteLimpo() },
      (erro, stdout, stderr) => {
        const texto = String(stdout).trim();
        try {
          const json = JSON.parse(texto) as { erro?: string };
          if (json.erro !== undefined) {
            reject(new Error(json.erro));
            return;
          }
        } catch {
          /* sem JSON: segue; o arquivo de saida diz o que chegou */
        }
        if (erro !== null && erro !== undefined) {
          reject(new Error(String(stderr).trim() || erro.message));
          return;
        }
        resolve();
      },
    );
  });
}
