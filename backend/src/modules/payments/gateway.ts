import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { AuthError } from '../auth/errors.js';

export type GatewayPaymentStatus = 'AUTHORIZED' | 'CAPTURED' | 'FAILED';

export interface PaymentGateway {
  readonly name: string;
  initiate(input: {
    paymentId: string;
    amount: string;
    currency: string;
  }): Promise<{ providerReference: string; checkoutUrl?: string }>;
  refund(input: {
    paymentId: string;
    amount: string;
  }): Promise<{ providerReference: string }>;
  verifyWebhook(rawBody: string, signature: string): GatewayWebhookEvent;
}

export interface GatewayWebhookEvent {
  eventId: string;
  paymentId: string;
  providerReference: string;
  status: GatewayPaymentStatus;
}

export class DevelopmentPaymentGateway implements PaymentGateway {
  readonly name = 'development';

  async initiate(input: {
    paymentId: string;
    amount: string;
    currency: string;
  }): Promise<{ providerReference: string; checkoutUrl?: string }> {
    void input;
    return {
      providerReference: `dev_${randomUUID()}`,
      checkoutUrl: 'http://localhost:3000/payment/development',
    };
  }

  async refund(input: {
    paymentId: string;
    amount: string;
  }): Promise<{ providerReference: string }> {
    void input;
    return { providerReference: `dev_refund_${randomUUID()}` };
  }

  verifyWebhook(): GatewayWebhookEvent {
    throw new AuthError('Development gateway does not accept webhooks', 400);
  }
}

export class StripePaymentGateway implements PaymentGateway {
  readonly name = 'stripe';

  async initiate(input: {
    paymentId: string;
    amount: string;
    currency: string;
  }): Promise<{ providerReference: string; checkoutUrl?: string }> {
    void input;
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new AuthError('Stripe payment integration is not configured', 503);
    }
    throw new AuthError(
      'Stripe adapter is ready but live onboarding is required',
      503,
    );
  }

  async refund(input: {
    paymentId: string;
    amount: string;
  }): Promise<{ providerReference: string }> {
    void input;
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new AuthError('Stripe payment integration is not configured', 503);
    }
    throw new AuthError(
      'Stripe adapter is ready but live onboarding is required',
      503,
    );
  }

  verifyWebhook(rawBody: string, signature: string): GatewayWebhookEvent {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) {
      throw new AuthError('Stripe webhook verification is not configured', 503);
    }
    const fields = Object.fromEntries(
      signature.split(',').map((part) => {
        const [key, value] = part.split('=');
        return [key, value];
      }),
    );
    const timestamp = fields.t;
    const received = fields.v1;
    if (!timestamp || !received || !/^\d+$/.test(timestamp)) {
      throw new AuthError('Invalid payment webhook signature', 401);
    }
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
      throw new AuthError('Expired payment webhook signature', 401);
    }
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');
    const actualBuffer = Buffer.from(received, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      throw new AuthError('Invalid payment webhook signature', 401);
    }

    const payload = JSON.parse(rawBody) as GatewayWebhookEvent;
    if (
      typeof payload.eventId !== 'string' ||
      typeof payload.paymentId !== 'string' ||
      typeof payload.providerReference !== 'string' ||
      !['AUTHORIZED', 'CAPTURED', 'FAILED'].includes(payload.status)
    ) {
      throw new AuthError('Invalid payment webhook event', 400);
    }
    return payload;
  }
}

export function getPaymentGateway(name: 'development' | 'stripe') {
  return name === 'stripe'
    ? new StripePaymentGateway()
    : new DevelopmentPaymentGateway();
}
