export interface RenderedOtpEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderOtpEmailLayout(params: {
  subject: string;
  heading: string;
  introHtml: string;
  securityNoteHtml: string;
  otp: string;
  expiresInMinutes: number;
  textLines: string[];
}): RenderedOtpEmail {
  const safeOtp = escapeHtml(params.otp);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(params.subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f7f8fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#171923;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#ffffff;border:1px solid #e5e8f0;border-radius:12px;padding:32px;">
            <tr>
              <td>
                <div style="display:inline-block;background-color:#5b5ce2;color:#ffffff;font-weight:700;font-size:15px;padding:6px 12px;border-radius:8px;letter-spacing:0.02em;">
                  Voxora
                </div>
                <h1 style="margin:20px 0 8px;font-size:22px;line-height:1.3;color:#171923;">
                  ${escapeHtml(params.heading)}
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#697386;">
                  ${params.introHtml}
                </p>
                <div style="margin:24px 0;padding:20px;background-color:#f7f8fc;border:1px solid #e5e8f0;border-radius:10px;text-align:center;">
                  <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#697386;margin-bottom:8px;">
                    Verification Code
                  </div>
                  <div style="font-size:32px;font-weight:700;letter-spacing:0.28em;color:#171923;font-family:'Courier New',Courier,monospace;">
                    ${safeOtp}
                  </div>
                </div>
                <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#171923;">
                  This code expires in <strong>${params.expiresInMinutes} minutes</strong>.
                </p>
                <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#697386;">
                  ${params.securityNoteHtml}
                </p>
                <hr style="border:none;border-top:1px solid #e5e8f0;margin:24px 0;" />
                <p style="margin:0;font-size:12px;color:#697386;">
                  Voxora — Every Voice Matters.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    subject: params.subject,
    html,
    text: params.textLines.join('\n'),
  };
}

export function renderRegistrationOtpEmailTemplate(params: {
  displayName: string;
  otp: string;
  expiresInMinutes: number;
}): RenderedOtpEmail {
  const safeName = escapeHtml(params.displayName.trim() || 'there');
  const plainName = params.displayName.trim() || 'there';

  return renderOtpEmailLayout({
    subject: 'Verify your Voxora email address',
    heading: 'Verify your email address',
    introHtml: `Hi ${safeName}, welcome to Voxora. Enter the 6-digit verification code below to finish creating your account.`,
    securityNoteHtml:
      'For your security, never share this verification code with anyone. If you did not request a Voxora account, you can safely ignore this message.',
    otp: params.otp,
    expiresInMinutes: params.expiresInMinutes,
    textLines: [
      `Hi ${plainName},`,
      '',
      'Welcome to Voxora! Use the verification code below to verify your email address and activate your account:',
      '',
      `Verification code: ${params.otp}`,
      '',
      `This code expires in ${params.expiresInMinutes} minutes.`,
      'For your security, do not share this code with anyone.',
      '',
      'If you did not create a Voxora account, you can safely ignore this email.',
      '',
      'Voxora — Every Voice Matters.',
    ],
  });
}

export function renderPasswordResetOtpEmailTemplate(params: {
  displayName: string;
  otp: string;
  expiresInMinutes: number;
}): RenderedOtpEmail {
  const safeName = escapeHtml(params.displayName.trim() || 'there');
  const plainName = params.displayName.trim() || 'there';

  return renderOtpEmailLayout({
    subject: 'Password reset for Voxora',
    heading: 'Reset your password',
    introHtml: `Hi ${safeName}, we received a request to reset the password for your Voxora account. Enter the 6-digit verification code below to continue.`,
    securityNoteHtml:
      'For your security, never share this verification code with anyone. If you did not request a password reset, you can safely ignore this email and your password will remain unchanged.',
    otp: params.otp,
    expiresInMinutes: params.expiresInMinutes,
    textLines: [
      `Hi ${plainName},`,
      '',
      'We received a request to reset the password for your Voxora account. Use the verification code below to continue:',
      '',
      `Verification code: ${params.otp}`,
      '',
      `This code expires in ${params.expiresInMinutes} minutes.`,
      'For your security, do not share this code with anyone.',
      '',
      'If you did not request a password reset, you can safely ignore this email.',
      '',
      'Voxora — Every Voice Matters.',
    ],
  });
}
