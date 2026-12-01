import { Injectable } from '@angular/core';
import JSZip from 'jszip';
import QrCode from 'qr-code-styling';
import { optionsFor } from '../../../shared/components/qr-thumb/qr-thumb.component';
import { designFromConfig } from '../models/qr-design';
import { QrItem, qrShareContent } from '../models/qr.model';

export type BatchResult = {
  generated: number;
  failed: number;
};

const EXPORT_SIZE = 512;

/**
 * Descarga en lote de los QR de una campana: genera PNG + SVG en el cliente con el
 * mismo motor que la previsualizacion (`qr-code-styling`) y empaqueta todo en un ZIP
 * (`png/` y `svg/`). Sin almacenamiento de imagenes en el backend.
 */
@Injectable({ providedIn: 'root' })
export class QrBatchDownloadService {
  async downloadZip(campaignName: string, qrs: QrItem[]): Promise<BatchResult> {
    const zip = new JSZip();
    const pngs = zip.folder('png');
    const svgs = zip.folder('svg');
    const usedNames = new Set<string>();
    let generated = 0;
    let failed = 0;

    for (const qr of qrs) {
      try {
        const instance = new QrCode({
          type: 'svg',
          margin: 1,
          qrOptions: { errorCorrectionLevel: 'M' },
          data: qrShareContent(qr),
          ...optionsFor(designFromConfig(qr.designConfig), EXPORT_SIZE),
        });
        const png = await instance.getRawData('png');
        const svg = await instance.getRawData('svg');
        if (!png || !svg) {
          failed += 1;
          continue;
        }
        const base = this.uniqueName(qr, usedNames);
        pngs?.file(`${base}.png`, png);
        svgs?.file(`${base}.svg`, svg);
        generated += 1;
      } catch {
        failed += 1;
      }
    }

    if (generated === 0) {
      return { generated, failed };
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    this.save(blob, `libreqr-${slugify(campaignName) || 'campana'}.zip`);
    return { generated, failed };
  }

  private uniqueName(qr: QrItem, used: Set<string>): string {
    const root = slugify(qr.name || qr.slug || qr.id) || 'qr';
    let candidate = root;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${root}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  }

  private save(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }
}

/** Nombre de fichero seguro: minusculas, sin acentos ni simbolos raros. */
function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
