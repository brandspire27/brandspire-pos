export function validUnitPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    && Number.isSafeInteger(Math.round(value * 100))
    && Math.abs(value * 100 - Math.round(value * 100)) < 0.00001;
}

export function parseUnitPrice(value: string): number | null {
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null;
  const amount = Number(text);
  return validUnitPrice(amount) ? amount : null;
}

export function billUnitPrice(item: { selling_price: number; unitPrice?: number }): number {
  const amount = item.unitPrice === undefined ? Number(item.selling_price) : item.unitPrice;
  if (item.unitPrice === undefined ? !Number.isFinite(amount) || amount < 0 : !validUnitPrice(amount)) throw new Error('Enter a valid item price with up to two decimal places.');
  return amount;
}

export function billItemInput(item: { id: string; quantity: number; selling_price: number; unitPrice?: number; tax_rate: number; tax_inclusive: boolean }) {
  billUnitPrice(item);
  return { productId: item.id, quantity: item.quantity, expectedPrice: Number(item.selling_price),
    expectedTax: Number(item.tax_rate), expectedInclusive: Boolean(item.tax_inclusive),
    ...(item.unitPrice === undefined ? {} : { unitPrice: item.unitPrice }) };
}
