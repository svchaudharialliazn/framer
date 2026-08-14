import NextAuth, { type NextAuthConfig } from 'next-auth';
import { PrismaAdapter } from '@auth/prisma-adapter';
import Google from 'next-auth/providers/google';
import Nodemailer from 'next-auth/providers/nodemailer';

import { prisma } from '@/lib/db';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';

const logger = createLogger('auth');

/**
 * Auth.js v5 configuration.
 *
 * Session strategy is deliberately "database" (not the default JWT
 * strategy) per the security review: database sessions can be revoked
 * server-side (e.g. on password/account compromise) by deleting the
 * Session row, which a stateless JWT cannot be.
 *
 * Cookie config is intentionally NOT overridden here. Auth.js v5's default
 * cookie settings already set httpOnly, sameSite=lax, and secure (in
 * production) on the session/callback cookies, which the security review
 * confirmed satisfies our requirements. Do not add a custom `cookies` block
 * without re-checking that review — a "simpler" custom config is likely to
 * be *weaker* than the framework default, not stronger.
 */
export const authConfig: NextAuthConfig = {
  adapter: PrismaAdapter(prisma),
  providers: [
    Nodemailer({
      server: {
        host: config.EMAIL_SERVER_HOST,
        port: config.EMAIL_SERVER_PORT,
        auth: {
          user: config.EMAIL_SERVER_USER,
          pass: config.EMAIL_SERVER_PASSWORD,
        },
      },
      from: config.EMAIL_FROM,
      // Magic-link verification tokens must be short-lived per the security
      // review: 15 minutes, not the framework default of 24 hours.
      maxAge: 15 * 60,
      // Auth.js's default email template already sets target="_blank" on
      // the sign-in button, but several webmail clients (Gmail's web app
      // among them) strip or ignore that attribute on outbound links for
      // their own click-tracking/security reasons — there is no way to
      // force a specific tab behaviour from the sending side once that
      // happens. This override keeps target="_blank" AND adds
      // rel="noopener noreferrer" (the two are meant to be paired; a
      // blank-target link without noopener is a minor security smell) and a
      // plain-text fallback URL so the link still works even if a client
      // renders text/plain instead of the HTML part.
      async sendVerificationRequest({ identifier, url, provider }) {
        const nodemailerModule = await import('nodemailer');
        const transport = nodemailerModule.createTransport(provider.server);
        const host = new URL(url).host;

        await transport.sendMail({
          to: identifier,
          from: provider.from,
          subject: `Sign in to ${host}`,
          text: `Sign in to ${host}\n${url}\n\n`,
          html: `
            <body style="background: #f9f9f9;">
              <table width="100%" border="0" cellspacing="20" cellpadding="0"
                style="background: #fff; max-width: 600px; margin: auto; border-radius: 10px;">
                <tr>
                  <td align="center" style="padding: 10px 0px; font-size: 22px; font-family: Helvetica, Arial, sans-serif; color: #444;">
                    Sign in to <strong>${host}</strong>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding: 20px 0;">
                    <table border="0" cellspacing="0" cellpadding="0">
                      <tr>
                        <td align="center" style="border-radius: 5px;" bgcolor="#346df1">
                          <a href="${url}" target="_blank" rel="noopener noreferrer"
                            style="font-size: 18px; font-family: Helvetica, Arial, sans-serif; color: #fff; text-decoration: none; border-radius: 5px; padding: 10px 20px; border: 1px solid #346df1; display: inline-block; font-weight: bold;">
                            Sign in
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding: 0px 0px 10px 0px; font-size: 14px; line-height: 20px; font-family: Helvetica, Arial, sans-serif; color: #888;">
                    Or copy and paste this link into your browser:<br/>
                    <a href="${url}" target="_blank" rel="noopener noreferrer" style="color: #346df1; word-break: break-all;">${url}</a>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding: 0px 0px 10px 0px; font-size: 16px; line-height: 22px; font-family: Helvetica, Arial, sans-serif; color: #444;">
                    If you did not request this email you can safely ignore it.
                  </td>
                </tr>
              </table>
            </body>
          `,
        });
      },
    }),
    Google({
      clientId: config.GOOGLE_CLIENT_ID,
      clientSecret: config.GOOGLE_CLIENT_SECRET,
    }),
  ],
  secret: config.NEXTAUTH_SECRET,
  session: {
    strategy: 'database',
    maxAge: 7 * 24 * 60 * 60,
  },
  callbacks: {
    // Database-session strategy doesn't guarantee `session.user.id` is
    // populated by default — attach the Prisma User.id explicitly so
    // downstream route handlers can reliably read it.
    session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
      }
      return session;
    },
  },
  events: {
    // INFO log on every sign-in. Deliberately logs only `userId`, never
    // `email` — the project's logging policy forbids logging PII, and email
    // is PII.
    async signIn({ user, isNewUser }) {
      logger.info({ userId: user.id, isNewUser: isNewUser ?? false }, 'auth.signIn');
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
