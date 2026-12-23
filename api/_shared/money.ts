// Peso/centavo helpers — pure, shared by server and browser.

/** Parse a user-entered peso amount ("₱1,234.56", "1234.56", 1234.56) → integer centavos. */
export function pesosToCentavos(input: string | number): number {
  let raw: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('Invalid amount.');
    raw = String(input);
  } else if (typeof input === 'string') {
    raw = input.replace(/[,\s₱]/g, '');
  } else {
    throw new Error('Invalid amount.');
  }

  if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error('Invalid amount. Use up to two decimal places.');
  }

  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [pesosPart, centavosPart = ''] = unsigned.split('.');
  const total = Number(pesosPart) * 100 + Number(centavosPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(total)) throw new Error('Amount is too large.');
  return negative ? -total : total;
}

/** Format integer centavos for display: 123456 → "₱1,234.56". */
export function formatCentavos(centavos: number): string {
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(Math.round(centavos));
  const pesos = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return `${sign}₱${pesos.toLocaleString('en-PH')}.${rem}`;
}

/** Whole-peso input without decimals → centavos (for "amount in pesos" fields). */
export function wholePesosToCentavos(pesos: number): number {
  if (!Number.isInteger(pesos) || pesos < 0) throw new Error('Amount must be a non-negative whole peso.');
  const total = pesos * 100;
  if (!Number.isSafeInteger(total)) throw new Error('Amount is too large.');
  return total;
}
