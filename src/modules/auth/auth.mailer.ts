import type { FastifyBaseLogger } from "fastify";

/**
 * Envío de correos intercambiable. No hay servidor de correo: el mailer por defecto (desarrollo)
 * solo escribe el mensaje en el log (`app.log.info`). Para producción, implementar `Mailer`
 * (SMTP, SES, etc.) y registrarlo con `setMailer()` al arrancar.
 */
export type MailMessage = { to: string; subject: string; text: string; link?: string };

export interface Mailer {
  send(message: MailMessage, log: FastifyBaseLogger): Promise<void>;
}

const logMailer: Mailer = {
  async send(message, log) {
    log.info({ to: message.to, subject: message.subject, link: message.link }, `Correo (modo desarrollo, no enviado): ${message.text}`);
  },
};

let current: Mailer = logMailer;

export function setMailer(mailer: Mailer) {
  current = mailer;
}

export function getMailer(): Mailer {
  return current;
}

/** URL pública del frontend para armar enlaces (por defecto http://localhost:3000). */
export function frontUrl(): string {
  return (process.env.FRONT_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}
