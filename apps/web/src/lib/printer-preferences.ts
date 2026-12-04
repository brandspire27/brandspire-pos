export type PrinterTarget = 'system' | 'sc03';
export type PaperFormat = 'THERMAL_58MM' | 'THERMAL_80MM' | 'A4';
export type PrinterPreferences = { target: PrinterTarget; format: PaperFormat };
const key = 'brandspire.printer.preferences.v1';
const formats: PaperFormat[] = ['THERMAL_58MM', 'THERMAL_80MM', 'A4'];

/** Preferences belong to this device, since each counter may have a different printer. */
export function readPrinterPreferences(fallbackFormat: PaperFormat = 'THERMAL_58MM'): PrinterPreferences {
  const fallback: PrinterPreferences = { target: 'system', format: formats.includes(fallbackFormat) ? fallbackFormat : 'THERMAL_58MM' };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { ...fallback, target: window.localStorage.getItem('bsp.sc03.device') ? 'sc03' : 'system' };
    const value = JSON.parse(raw);
    return { target: value?.target === 'sc03' ? 'sc03' : 'system', format: formats.includes(value?.format) ? value.format : fallback.format };
  } catch { return fallback; }
}

export function savePrinterPreferences(value: Partial<PrinterPreferences>): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const next = { ...readPrinterPreferences(), ...value };
    if (!['system', 'sc03'].includes(next.target) || !formats.includes(next.format)) return false;
    window.localStorage.setItem(key, JSON.stringify(next));
    return true;
  } catch { return false; }
}

/** The selected printer driver owns roll length; CSS cannot use "58mm auto". */
export function printPageSize(format: PaperFormat): string {
  return format === 'A4' ? 'A4' : 'auto';
}
