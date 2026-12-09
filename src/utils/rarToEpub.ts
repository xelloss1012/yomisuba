import { createExtractorFromData } from 'node-unrar-js';
import unrarWasmUrl from 'node-unrar-js/esm/js/unrar.wasm?url';
import { CbzOptions, comicFilesToEpub, isPagePictureName, PagePicture } from './cbzToEpub';

/**
 * A comic book archive in RAR (CBR, or a plain RAR of page pictures) as an EPUB of picture pages, as a
 * CBZ is. RAR is read with unrar compiled to WebAssembly (node-unrar-js, about 200 KB).
 */
export async function rarToEpub(
  data: ArrayBuffer,
  options: CbzOptions,
  // Given by tests, which run where the bundled file cannot be fetched.
  wasmBinary?: ArrayBuffer,
): Promise<{ blob: Blob; title: string }> {
  const binary = wasmBinary ?? await (await fetch(unrarWasmUrl)).arrayBuffer();
  const extractor = await createExtractorFromData({ wasmBinary: binary, data });
  const wanted = (name: string) => isPagePictureName(name) || /(^|\/)comicinfo\.xml$/i.test(name);
  const extracted = extractor.extract({
    files: (header) => !header.flags.directory && !header.flags.encrypted && wanted(header.name),
  });
  const files: PagePicture[] = [];
  for (const file of extracted.files) {
    if (file.extraction) files.push({ name: file.fileHeader.name.replace(/\\/g, '/'), data: file.extraction });
  }
  return comicFilesToEpub(files, options);
}
