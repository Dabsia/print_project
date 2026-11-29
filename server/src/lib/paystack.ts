import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * The two Paystack calls the wallet needs. Kept behind an interface so tests
 * can use a fake Paystack instead of the network.
 */
export interface PaystackClient {
  /** Starts a payment and returns the Paystack checkout page to send the student to. */
  initialize(input: {
    email: string;
    amountKobo: number;
    reference: string;
    callbackUrl: string;
    cancelUrl: string;
    metadata: Record<string, string>;
  }): Promise<{ authorizationUrl: string }>;
  /** Asks Paystack what happened to a payment. Null if Paystack has no such reference. */
  verify(reference: string): Promise<PaystackTransaction | null>;
}

export interface PaystackTransaction {
  reference: string;
  /** success, failed, abandoned, reversed, ongoing, pending, processing, queued */
  status: string;
  amountKobo: number;
  currency: string;
  paidAt: Date | null;
  channel: string | null;
}

export class PaystackError extends Error {
  override name = 'PaystackError';
}

const envelope = z.object({ status: z.boolean(), message: z.string().optional(), data: z.unknown() });

const initializeData = z.object({ authorization_url: z.url(), access_code: z.string(), reference: z.string() });

export const transactionData = z.object({
  reference: z.string(),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  paid_at: z.string().nullish(),
  paidAt: z.string().nullish(),
  channel: z.string().nullish(),
});

export function toTransaction(data: z.infer<typeof transactionData>): PaystackTransaction {
  const paidAt = data.paid_at ?? data.paidAt;
  return {
    reference: data.reference,
    status: data.status,
    amountKobo: data.amount,
    currency: data.currency,
    paidAt: paidAt ? new Date(paidAt) : null,
    channel: data.channel ?? null,
  };
}

const TIMEOUT_MS = 15_000;

export function paystackClient(secretKey: string, baseUrl = 'https://api.paystack.co'): PaystackClient {
  async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
    let res: Response;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new PaystackError(`could not reach Paystack: ${(err as Error).message}`);
    }
    const parsed = envelope.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new PaystackError(`unexpected response from Paystack (HTTP ${res.status})`);
    return { httpStatus: res.status, ...parsed.data };
  }

  return {
    async initialize(input) {
      const result = await call('POST', '/transaction/initialize', {
        email: input.email,
        amount: input.amountKobo,
        currency: 'NGN',
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: { ...input.metadata, cancel_action: input.cancelUrl },
      });
      if (!result.status) throw new PaystackError(`Paystack refused to start the payment: ${result.message ?? result.httpStatus}`);
      const data = initializeData.parse(result.data);
      return { authorizationUrl: data.authorization_url };
    },

    async verify(reference) {
      const result = await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
      if (!result.status) {
        if (result.httpStatus === 404 || /not found/i.test(result.message ?? '')) return null;
        throw new PaystackError(`Paystack could not check the payment: ${result.message ?? result.httpStatus}`);
      }
      return toTransaction(transactionData.parse(result.data));
    },
  };
}

/**
 * Paystack signs every webhook with HMAC-SHA512 of the raw body, using the
 * secret key. Checking it proves the request really came from Paystack.
 */
export function isValidPaystackSignature(rawBody: Buffer, signature: string | undefined, secretKey: string): boolean {
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = createHmac('sha512', secretKey).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
