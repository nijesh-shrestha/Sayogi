export interface NotificationMessage {
  recipient: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface NotificationChannelProvider {
  readonly channel: 'EMAIL' | 'SMS';
  send(message: NotificationMessage): Promise<void>;
}

export class ConfiguredNotificationProvider implements NotificationChannelProvider {
  constructor(
    readonly channel: 'EMAIL' | 'SMS',
    private readonly sender: (message: NotificationMessage) => Promise<void>,
  ) {}

  send(message: NotificationMessage) {
    return this.sender(message);
  }
}

export class DevelopmentNotificationProvider implements NotificationChannelProvider {
  constructor(readonly channel: 'EMAIL' | 'SMS') {}

  async send(message: NotificationMessage) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        `${this.channel} notification provider is not configured`,
      );
    }
    console.info(`[notification:${this.channel}]`, {
      recipient: message.recipient,
      title: message.title,
    });
  }
}

export function getNotificationProvider(channel: 'EMAIL' | 'SMS') {
  if (channel === 'SMS' && process.env.SMS_PROVIDER === 'twilio') {
    return new TwilioNotificationProvider();
  }
  if (channel === 'EMAIL' && process.env.EMAIL_PROVIDER === 'resend') {
    return new ResendNotificationProvider();
  }
  return new DevelopmentNotificationProvider(channel);
}

export class TwilioNotificationProvider implements NotificationChannelProvider {
  readonly channel = 'SMS' as const;

  async send(message: NotificationMessage) {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!accountSid || !authToken || !from) {
      throw new Error(
        'Twilio requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER',
      );
    }

    const body = new URLSearchParams({
      To: message.recipient,
      From: from,
      Body: `${message.title}\n${message.body}`,
    });
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      },
    );
    if (!response.ok) {
      throw new Error(
        `Twilio notification failed with status ${response.status}`,
      );
    }
  }
}

export class ResendNotificationProvider implements NotificationChannelProvider {
  readonly channel = 'EMAIL' as const;

  async send(message: NotificationMessage) {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!apiKey || !from) {
      throw new Error('Resend requires RESEND_API_KEY and RESEND_FROM_EMAIL');
    }

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [message.recipient],
        subject: message.title,
        text: message.body,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Resend notification failed with status ${response.status}`,
      );
    }
  }
}
