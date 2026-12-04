export type PendingBillSubmission = { id: string; fingerprint: string; sent?: boolean };

export function prepareBillSubmission(pending: PendingBillSubmission | null, input: Record<string, unknown>, newId: () => string): PendingBillSubmission {
  const fingerprint = JSON.stringify(input);
  if (pending && pending.fingerprint !== fingerprint && pending.sent !== false) {
    throw new Error('The previous bill is awaiting confirmation. Retry the original bill before changing it.');
  }
  return pending?.fingerprint === fingerprint ? pending : { id: newId(), fingerprint, sent: false };
}

export function originalBillInput(pending: PendingBillSubmission): Record<string, unknown> {
  const input = JSON.parse(pending.fingerprint);
  if (!input || !Array.isArray(input.items) || input.items.length === 0) throw new Error('The original bill could not be read. Check saved bills before creating another one.');
  return input;
}

export function canReleaseBillSubmission(previouslyUncertain: boolean, requestStarted: boolean, error: unknown): boolean {
  if (previouslyUncertain) return false;
  if (!requestStarted) return true;
  const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
  // A timeout, interrupted connection or server error may follow a committed sale.
  return [400, 401, 403, 404, 409, 422, 429].includes(status);
}
