// Baixa o ffmpeg do YTA para vendor/ (build "essentials" da gyan.dev — a fonte de Windows indicada
// pelo ffmpeg.org —, pelo espelho dela no GitHub) e confere o SHA-256 publicado. Roda antes de
// `npm start` e `npm run dist`; com a versão certa já em vendor/, não baixa de novo.
//
// Substitui o ffmpeg-static, que parou no ffmpeg 6.1.1 (dez/2023): o ffmpeg abre arquivos baixados
// da internet, então fica numa versão atual e fixada aqui.
// Atualizar: trocar VERSION e SHA256 — conferir o hash em gyan.dev/ffmpeg/builds (arquivo .sha256)
// E no "digest" do asset em github.com/GyanD/codexffmpeg/releases (os dois têm de bater).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const VERSION = '9.1';
const SHA256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const URL = `https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/ffmpeg-${VERSION}-essentials_build.zip`;
const DIR = 'vendor';
const EXE = join(DIR, 'ffmpeg.exe');
const LICENSE = join(DIR, 'ffmpeg-LICENSE.txt');
const STAMP = join(DIR, 'ffmpeg.version');
const want = `${VERSION} ${SHA256}`;

if (existsSync(EXE) && existsSync(LICENSE) && existsSync(STAMP) && readFileSync(STAMP, 'utf8').trim() === want) process.exit(0);

mkdirSync(DIR, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'yta-ffmpeg-'));
try {
  const zip = join(tmp, 'ffmpeg.zip');
  console.log(`▶ Baixando o ffmpeg ${VERSION} (gyan.dev, ~115 MB)…`);
  const res = await fetch(URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download do ffmpeg falhou: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(zip));

  const hash = createHash('sha256');
  await pipeline(createReadStream(zip), hash);
  const got = hash.digest('hex');
  if (got !== SHA256) throw new Error(`SHA-256 do ffmpeg não confere (esperado ${SHA256}, veio ${got})`);

  // Só o ffmpeg.exe e a licença (o zip traz também ffprobe, ffplay e a documentação). O tar do
  // Windows (bsdtar) abre zip; o do Git Bash não — por isso o caminho completo.
  const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const root = `ffmpeg-${VERSION}-essentials_build`;
  execFileSync(tar, ['-xf', zip, '-C', tmp, `${root}/bin/ffmpeg.exe`, `${root}/LICENSE`]);
  copyFileSync(join(tmp, root, 'bin', 'ffmpeg.exe'), EXE);
  copyFileSync(join(tmp, root, 'LICENSE'), LICENSE);
  writeFileSync(STAMP, `${want}\n`);
  console.log(`✔ ffmpeg ${VERSION} em ${EXE}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
