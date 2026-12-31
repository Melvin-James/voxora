import { useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAppDispatch, useAppSelector } from '@/app/store/hooks';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { FormField } from '@/components/molecules/FormField';
import { useResendVerificationMutation, useVerifyEmailMutation } from '@/features/auth/authApi';
import { updatePendingResendWindow } from '@/features/auth/authSlice';
import { AuthFormCard } from '@/features/auth/components/AuthFormCard';
import {
  mapValidationErrorsToForm,
  maskEmailAddress,
  parseApiError,
} from '@/features/auth/utils/apiError';
import {
  emailSchema,
  verifyEmailFormSchema,
  type VerifyEmailFormValues,
} from '@/features/auth/validation/authSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';

interface VerifyLocationState {
  email?: string;
  maskedEmail?: string;
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function sanitizeOtpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function VerifyEmailPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state as VerifyLocationState | null;
  const pendingVerification = useAppSelector((state) => state.auth.pendingVerification);

  const resolvedEmail = pendingVerification?.email ?? locationState?.email ?? '';
  const [verifyEmailMutation, { isLoading: isVerifying }] = useVerifyEmailMutation();
  const [resendMutation, { isLoading: isResending }] = useResendVerificationMutation();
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
    control,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<VerifyEmailFormValues>({
    resolver: zodResolver(verifyEmailFormSchema),
    mode: 'onBlur',
    defaultValues: {
      email: resolvedEmail,
      otp: '',
    },
  });

  const watchedEmail = useWatch({ control, name: 'email' });
  const displayMaskedEmail =
    pendingVerification?.maskedEmail ??
    locationState?.maskedEmail ??
    (watchedEmail.trim().includes('@') ? maskEmailAddress(watchedEmail) : 'your email address');

  const cooldownSecondsRemaining = pendingVerification
    ? Math.max(0, Math.ceil((pendingVerification.resendAvailableAtMs - nowMs) / 1000))
    : 0;
  const expirySecondsRemaining = pendingVerification
    ? Math.max(0, Math.ceil((pendingVerification.expiresAtMs - nowMs) / 1000))
    : null;

  const isBusy = isSubmitting || isVerifying;

  const onSubmit = async (values: VerifyEmailFormValues) => {
    setFormError(null);

    try {
      await verifyEmailMutation(values).unwrap();
      notifySuccess('Email verified. Welcome to Voxora!', {
        id: TOAST_IDS.AUTH_ACTION,
      });
      void navigate('/dashboard', { replace: true });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to verify your code. Please try again.');
      const mapped = mapValidationErrorsToForm(parsed, setError, ['email', 'otp']);

      if (mapped) {
        return;
      }

      if (parsed.status === 429 && parsed.code !== 'OTP_ATTEMPTS_EXCEEDED') {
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

      if (parsed.code === 'OTP_EXPIRED') {
        const now = Date.now();
        dispatch(
          updatePendingResendWindow({
            resendAvailableAtMs: now,
            expiresAtMs: now,
          }),
        );
      }

      setFormError(parsed.message);
    }
  };

  const handleResend = async () => {
    setFormError(null);

    const parsedEmail = emailSchema.safeParse(watchedEmail);
    if (!parsedEmail.success) {
      setError('email', {
        type: 'manual',
        message: parsedEmail.error.issues[0]?.message ?? 'Enter a valid email address',
      });
      return;
    }

    try {
      const response = await resendMutation({ email: parsedEmail.data }).unwrap();
      const now = Date.now();
      const resendAvailableAtMs = now + response.data.resendCooldownSeconds * 1000;
      dispatch(
        updatePendingResendWindow({
          resendAvailableAtMs,
          expiresAtMs: now + 10 * 60 * 1000,
        }),
      );

      notifySuccess('A new verification code has been sent.', {
        id: TOAST_IDS.AUTH_ACTION,
      });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to resend verification code.');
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
          dispatch(
            updatePendingResendWindow({
              resendAvailableAtMs: Date.now() + retrySeconds * 1000,
            }),
          );
        }
      }
      notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
    }
  };

  return (
    <AuthFormCard
      badge="Email verification"
      title="Enter verification code"
      description={`We sent a 6-digit verification code to ${displayMaskedEmail}.`}
      footer={
        <p>
          Need to use another account?{' '}
          <Link to="/register" className="font-medium text-brand hover:underline">
            Back to registration
          </Link>
        </p>
      }
    >
      <form
        noValidate
        onSubmit={(event) => void handleSubmit(onSubmit)(event)}
        className="space-y-4"
      >
        {expirySecondsRemaining !== null ? (
          <div className="flex items-center justify-between rounded-control border border-line bg-canvas px-3 py-2 text-xs">
            <span className="text-ink-muted">Code validity</span>
            {expirySecondsRemaining > 0 ? (
              <Badge tone="brand">Expires in {formatCountdown(expirySecondsRemaining)}</Badge>
            ) : (
              <Badge tone="danger">Code expired — request a new one</Badge>
            )}
          </div>
        ) : null}

        {formError ? (
          <div
            role="alert"
            className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
          >
            {formError}
          </div>
        ) : null}

        <FormField id="verify-email" label="Email address" required error={errors.email?.message}>
          <Input
            id="verify-email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            hasError={Boolean(errors.email)}
            aria-describedby={errors.email ? 'verify-email-error' : undefined}
            {...register('email')}
          />
        </FormField>

        <FormField
          id="verify-otp"
          label="6-digit verification code"
          required
          hint="Paste or type the 6-digit code from your email."
          error={errors.otp?.message}
        >
          <Controller
            name="otp"
            control={control}
            render={({ field }) => (
              <Input
                id="verify-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                hasError={Boolean(errors.otp)}
                aria-describedby={errors.otp ? 'verify-otp-error' : 'verify-otp-hint'}
                className="text-center font-mono text-xl tracking-[0.4em]"
                value={field.value}
                onBlur={field.onBlur}
                onChange={(event) => field.onChange(sanitizeOtpInput(event.target.value))}
                onPaste={(event) => {
                  event.preventDefault();
                  const pasted = event.clipboardData.getData('text');
                  field.onChange(sanitizeOtpInput(pasted));
                }}
              />
            )}
          />
        </FormField>

        <Button type="submit" className="w-full" disabled={isBusy}>
          {isBusy ? 'Verifying code…' : 'Verify & continue'}
        </Button>

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs text-ink-muted">Didn&apos;t receive the email?</span>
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
    </AuthFormCard>
  );
}
