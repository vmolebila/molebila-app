export interface OtpMessage {
  userId: string;
  email: string;
  code: string;
  expiresInMinutes: number;
}

/** Pluggable delivery channel for one-time codes. */
export interface OtpSender {
  readonly name: string;
  send(msg: OtpMessage): Promise<void>;
}

/** Dev sender: prints the code. In production it only records that a code was issued. */
export class ConsoleOtpSender implements OtpSender {
  readonly name = 'console';
  constructor(
    private production: boolean,
    private log: (line: string) => void = (l) => console.log(l),
  ) {}
  async send(m: OtpMessage): Promise<void> {
    if (this.production) this.log(`[molebila] sign-in code issued for ${m.userId} (not printed in production; use OTP_SENDER=smtp)`);
    else this.log(`[molebila] DEV sign-in code for ${m.userId}: ${m.code} (valid ${m.expiresInMinutes} min)`);
  }
}

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** Sends the code by email through SMTP. `nodemailer` is loaded only when this sender is used. */
export class SmtpOtpSender implements OtpSender {
  readonly name = 'smtp';
  private transport: Promise<{ sendMail(o: Record<string, unknown>): Promise<unknown> }> | undefined;
  constructor(private cfg: SmtpSettings) {}

  private getTransport() {
    this.transport ??= import('nodemailer').then((m) =>
      (m.default ?? m).createTransport({
        host: this.cfg.host,
        port: this.cfg.port,
        secure: this.cfg.secure,
        auth: this.cfg.user ? { user: this.cfg.user, pass: this.cfg.pass ?? '' } : undefined,
        requireTLS: !this.cfg.secure && !!this.cfg.user, // never send credentials in clear text
      }),
    );
    return this.transport;
  }

  async send(m: OtpMessage): Promise<void> {
    const t = await this.getTransport();
    await t.sendMail({
      from: this.cfg.from,
      to: m.email,
      subject: 'Your molebila sign-in code',
      text: `Your sign-in code is ${m.code}. It expires in ${m.expiresInMinutes} minutes and can be used once.\n\nIf you did not request it, ignore this message.`,
    });
  }
}
