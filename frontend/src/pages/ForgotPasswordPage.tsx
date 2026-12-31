import { useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { OtpCodeInput } from '@/components/atoms/OtpCodeInput';
import { PasswordInput } from '@/components/atoms/PasswordInput';
import { FormField } from '@/components/molecules/FormField';
import {
  useForgotPasswordMutation,
  useResendPasswordResetOtpMutation,
  useResetPasswordMutation,
  useVerifyPasswordResetOtpMutation,
} from '@/features/auth/authApi';
import { AuthFormCard } from '@/features/auth/components/AuthFormCard';
import { mapValidationErrorsToForm, parseApiError } from '@/features/auth/utils/apiError';
import { formatCountdown } from '@/features/auth/utils/countdown';
import {
  forgotPasswordFormSchema,
  resetPasswordFormSchema,
  verifyPasswordResetOtpFormSchema,
  type ForgotPasswordFormValues,
  type ResetPasswordFormValues,
  type VerifyPasswordResetOtpFormValues,
} from '@/features/auth/validation/authSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';

type RecoveryStep = 'email' | 'otp' | 'reset';

function handleGeneralOrToastError(
  parsed: ReturnType<typeof parseApiError>,
  setFormError: (msg: string) => void,
  inlineRateLimitCodes: ReadonlyArray<string> = [],
): void {
  if (parsed.status === 429 && (!parsed.code || !inlineRateLimitCodes.includes(parsed.code))) {
    notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
    return;
  }

  if (
    parsed.code === 'NETWORK_ERROR' ||
    parsed.code === 'TIMEOUT_ERROR' ||
    (parsed.status !== undefined && parsed.status >= 500)
  ) {
    notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
    return;
  }

  setFormError(parsed.message);
}

interface EmailStepProps {
  initialEmail: string;
  onSuccess: (payload: {
    email: string;
    expiresInSeconds: number;
    resendCooldownSeconds: number;
  }) => void;
}

function ForgotPasswordEmailStep({ initialEmail, onSuccess }: EmailStepProps) {
  const [forgotPasswordMutation, { isLoading }] = useForgotPasswordMutation();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: { email: initialEmail },
  });

  const isBusy = isSubmitting || isLoading;

  const onSubmit = async (values: ForgotPasswordFormValues) => {
    setFormError(null);
    try {
      const response = await forgotPasswordMutation(values).unwrap();
      notifySuccess(response.message, { id: TOAST_IDS.AUTH_ACTION });
      onSuccess({
        email: values.email,
        expiresInSeconds: response.data.expiresInSeconds,
        resendCooldownSeconds: response.data.resendCooldownSeconds,
      });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to process your request. Please try again.');
      if (mapValidationErrorsToForm(parsed, setError, ['email'])) {
        return;
      }
      handleGeneralOrToastError(parsed, setFormError);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
      {formError ? (
        <div
          role="alert"
          className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {formError}
        </div>
      ) : null}

      <FormField id="forgot-email" label="Email address" required error={errors.email?.message}>
        <Input
          id="forgot-email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          hasError={Boolean(errors.email)}
          aria-describedby={errors.email ? 'forgot-email-error' : undefined}
          {...register('email')}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={isBusy}>
        {isBusy ? 'Sending reset code…' : 'Send reset code'}
      </Button>
    </form>
  );
}

interface OtpStepProps {
  email: string;
  expiresAtMs: number;
  resendAvailableAtMs: number;
  onResendWindowUpdate: (next: { resendAvailableAtMs: number; expiresAtMs?: number }) => void;
  onBackToEmail: () => void;
  onVerified: (payload: { resetToken: string; expiresInSeconds: number }) => void;
}

function ForgotPasswordOtpStep({
  email,
  expiresAtMs,
  resendAvailableAtMs,
  onResendWindowUpdate,
  onBackToEmail,
  onVerified,
}: OtpStepProps) {
  const [verifyOtpMutation, { isLoading: isVerifying }] = useVerifyPasswordResetOtpMutation();
  const [resendOtpMutation, { isLoading: isResending }] = useResendPasswordResetOtpMutation();
  const [formError, setFormError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const {
    control,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<VerifyPasswordResetOtpFormValues>({
    resolver: zodResolver(verifyPasswordResetOtpFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: { otp: '' },
  });

  const cooldownSecondsRemaining = Math.max(0, Math.ceil((resendAvailableAtMs - nowMs) / 1000));
  const expirySecondsRemaining = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
  const isBusy = isSubmitting || isVerifying;

  const onSubmit = async (values: VerifyPasswordResetOtpFormValues) => {
    setFormError(null);
    try {
      const response = await verifyOtpMutation({ email, otp: values.otp }).unwrap();
      notifySuccess('Verification successful. Set your new password.', {
        id: TOAST_IDS.AUTH_ACTION,
      });
      onVerified({
        resetToken: response.data.resetToken,
        expiresInSeconds: response.data.expiresInSeconds,
      });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to verify your code. Please try again.');
      if (mapValidationErrorsToForm(parsed, setError, ['otp'])) {
        return;
      }

      if (parsed.code === 'OTP_EXPIRED') {
        const now = Date.now();
        onResendWindowUpdate({ resendAvailableAtMs: now, expiresAtMs: now });
      }

      handleGeneralOrToastError(parsed, setFormError, ['OTP_ATTEMPTS_EXCEEDED']);
    }
  };

  const handleResend = async () => {
    setFormError(null);
    try {
      const response = await resendOtpMutation({ email }).unwrap();
      const now = Date.now();
      onResendWindowUpdate({
        resendAvailableAtMs: now + response.data.resendCooldownSeconds * 1000,
        expiresAtMs: now + response.data.expiresInSeconds * 1000,
      });
      notifySuccess(response.message, { id: TOAST_IDS.AUTH_ACTION });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to resend reset code.');
      if (
        parsed.status === 429 &&
        parsed.details &&
        typeof parsed.details === 'object' &&
        'retryAfterSeconds' in parsed.details
      ) {
        const retrySeconds = Number(
          (parsed.details as { retryAfterSeconds?: unknown }).retryAfterSeconds,
        );
        if (Number.isFinite(retrySeconds) && retrySeconds > 0) {
          onResendWindowUpdate({ resendAvailableAtMs: Date.now() + retrySeconds * 1000 });
        }
      }
      notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
      <div className="rounded-control border border-line bg-canvas px-3.5 py-2.5 text-xs text-ink-muted">
        If an account exists for <span className="font-medium text-ink">{email}</span>, password
        reset instructions have been sent.
      </div>

      <div className="flex items-center justify-between rounded-control border border-line bg-canvas px-3 py-2 text-xs">
        <span className="text-ink-muted">Code validity</span>
        {expirySecondsRemaining > 0 ? (
          <Badge tone="brand">Expires in {formatCountdown(expirySecondsRemaining)}</Badge>
        ) : (
          <Badge tone="danger">Code expired — request a new one</Badge>
        )}
      </div>

      {formError ? (
        <div
          role="alert"
          className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {formError}
        </div>
      ) : null}

      <FormField
        id="reset-otp"
        label="6-digit verification code"
        required
        hint="Paste or type the 6-digit code from your email."
        error={errors.otp?.message}
      >
        <Controller
          name="otp"
          control={control}
          render={({ field }) => (
            <OtpCodeInput
              id="reset-otp"
              hasError={Boolean(errors.otp)}
              aria-describedby={errors.otp ? 'reset-otp-error' : 'reset-otp-hint'}
              value={field.value}
              onBlur={field.onBlur}
              onValueChange={field.onChange}
            />
          )}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={isBusy}>
        {isBusy ? 'Verifying code…' : 'Verify code'}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onBackToEmail}>
          Change email
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isResending || isBusy || cooldownSecondsRemaining > 0}
          onClick={() => void handleResend()}
        >
          {isResending
            ? 'Sending…'
            : cooldownSecondsRemaining > 0
              ? `Resend in ${cooldownSecondsRemaining}s`
              : 'Resend code'}
        </Button>
      </div>
    </form>
  );
}

interface ResetStepProps {
  email: string;
  resetToken: string;
  grantExpiresAtMs: number;
  onStartOver: () => void;
  onCompleted: () => void;
}

function ForgotPasswordResetStep({
  email,
  resetToken,
  grantExpiresAtMs,
  onStartOver,
  onCompleted,
}: ResetStepProps) {
  const [resetPasswordMutation, { isLoading }] = useResetPasswordMutation();
  const [formError, setFormError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: { password: '', confirmPassword: '' },
  });

  const grantSecondsRemaining = Math.max(0, Math.ceil((grantExpiresAtMs - nowMs) / 1000));
  const isBusy = isSubmitting || isLoading;

  const onSubmit = async (values: ResetPasswordFormValues) => {
    setFormError(null);
    try {
      await resetPasswordMutation({
        email,
        resetToken,
        password: values.password,
        confirmPassword: values.confirmPassword,
      }).unwrap();

      notifySuccess('Password reset successful. Please sign in with your new password.', {
        id: TOAST_IDS.AUTH_ACTION,
      });
      onCompleted();
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to reset password. Please try again.');
      if (mapValidationErrorsToForm(parsed, setError, ['password', 'confirmPassword'])) {
        return;
      }
      handleGeneralOrToastError(parsed, setFormError);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
      <div className="flex items-center justify-between rounded-control border border-line bg-canvas px-3 py-2 text-xs">
        <span className="text-ink-muted">Reset authorization</span>
        {grantSecondsRemaining > 0 ? (
          <Badge tone="brand">Expires in {formatCountdown(grantSecondsRemaining)}</Badge>
        ) : (
          <Badge tone="danger">Session expired — start over</Badge>
        )}
      </div>

      {formError ? (
        <div
          role="alert"
          className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {formError}
        </div>
      ) : null}

      <FormField
        id="new-password"
        label="New password"
        required
        hint="8+ characters with uppercase, lowercase, number, and special character."
        error={errors.password?.message}
      >
        <PasswordInput
          id="new-password"
          autoComplete="new-password"
          placeholder="Create a strong password"
          hasError={Boolean(errors.password)}
          aria-describedby={errors.password ? 'new-password-error' : 'new-password-hint'}
          {...register('password')}
        />
      </FormField>

      <FormField
        id="confirm-new-password"
        label="Confirm new password"
        required
        error={errors.confirmPassword?.message}
      >
        <PasswordInput
          id="confirm-new-password"
          autoComplete="new-password"
          placeholder="Re-enter your new password"
          hasError={Boolean(errors.confirmPassword)}
          aria-describedby={errors.confirmPassword ? 'confirm-new-password-error' : undefined}
          {...register('confirmPassword')}
        />
      </FormField>

      <Button type="submit" className="w-full" disabled={isBusy}>
        {isBusy ? 'Updating password…' : 'Reset password'}
      </Button>

      <div className="flex justify-center pt-1">
        <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onStartOver}>
          Start over
        </Button>
      </div>
    </form>
  );
}

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<RecoveryStep>('email');
  const [email, setEmail] = useState('');
  const [expiresAtMs, setExpiresAtMs] = useState(0);
  const [resendAvailableAtMs, setResendAvailableAtMs] = useState(0);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [grantExpiresAtMs, setGrantExpiresAtMs] = useState(0);

  useEffect(() => {
    return () => {
      setResetToken(null);
    };
  }, []);

  const stepMeta: Record<RecoveryStep, { badge: string; title: string; description: string }> = {
    email: {
      badge: 'Account recovery',
      title: 'Reset your password',
      description: 'Enter your email address and we will send you a 6-digit reset code.',
    },
    otp: {
      badge: 'Step 2 of 3',
      title: 'Enter reset code',
      description:
        'Enter the 6-digit verification code from your email to authorize a password reset.',
    },
    reset: {
      badge: 'Step 3 of 3',
      title: 'Set new password',
      description: 'Choose a strong new password for your Voxora account.',
    },
  };

  const currentMeta = stepMeta[step];

  return (
    <AuthFormCard
      badge={currentMeta.badge}
      title={currentMeta.title}
      description={currentMeta.description}
      footer={
        <p>
          Remembered your password?{' '}
          <Link to="/login" className="font-medium text-brand hover:underline">
            Back to sign in
          </Link>
        </p>
      }
    >
      {step === 'email' ? (
        <ForgotPasswordEmailStep
          initialEmail={email}
          onSuccess={({ email: submittedEmail, expiresInSeconds, resendCooldownSeconds }) => {
            const now = Date.now();
            setEmail(submittedEmail);
            setExpiresAtMs(now + expiresInSeconds * 1000);
            setResendAvailableAtMs(now + resendCooldownSeconds * 1000);
            setResetToken(null);
            setStep('otp');
          }}
        />
      ) : null}

      {step === 'otp' ? (
        <ForgotPasswordOtpStep
          email={email}
          expiresAtMs={expiresAtMs}
          resendAvailableAtMs={resendAvailableAtMs}
          onResendWindowUpdate={({
            resendAvailableAtMs: nextCooldown,
            expiresAtMs: nextExpiry,
          }) => {
            setResendAvailableAtMs(nextCooldown);
            if (nextExpiry !== undefined) {
              setExpiresAtMs(nextExpiry);
            }
          }}
          onBackToEmail={() => {
            setResetToken(null);
            setStep('email');
          }}
          onVerified={({ resetToken: issuedToken, expiresInSeconds }) => {
            setResetToken(issuedToken);
            setGrantExpiresAtMs(Date.now() + expiresInSeconds * 1000);
            setStep('reset');
          }}
        />
      ) : null}

      {step === 'reset' && resetToken ? (
        <ForgotPasswordResetStep
          email={email}
          resetToken={resetToken}
          grantExpiresAtMs={grantExpiresAtMs}
          onStartOver={() => {
            setResetToken(null);
            setStep('email');
          }}
          onCompleted={() => {
            setResetToken(null);
            setEmail('');
            void navigate('/login', { replace: true });
          }}
        />
      ) : null}
    </AuthFormCard>
  );
}
