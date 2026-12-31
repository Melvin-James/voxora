import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAppDispatch } from '@/app/store/hooks';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { PasswordInput } from '@/components/atoms/PasswordInput';
import { FormField } from '@/components/molecules/FormField';
import { useLoginMutation } from '@/features/auth/authApi';
import { setPendingVerification } from '@/features/auth/authSlice';
import { AuthFormCard } from '@/features/auth/components/AuthFormCard';
import {
  mapValidationErrorsToForm,
  maskEmailAddress,
  parseApiError,
} from '@/features/auth/utils/apiError';
import { loginFormSchema, type LoginFormValues } from '@/features/auth/validation/authSchemas';
import { notifyError, notifyInfo, notifySuccess, TOAST_IDS } from '@/lib/toast';

interface LoginLocationState {
  from?: { pathname?: string; search?: string };
}

export function LoginPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const [loginMutation, { isLoading }] = useLoginMutation();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
    mode: 'onBlur',
    defaultValues: {
      email: '',
      password: '',
    },
  });

  const isBusy = isSubmitting || isLoading;

  const onSubmit = async (values: LoginFormValues) => {
    setFormError(null);

    try {
      await loginMutation(values).unwrap();
      notifySuccess('Signed in successfully.', { id: TOAST_IDS.AUTH_ACTION });

      const state = location.state as LoginLocationState | null;
      const destination =
        state?.from?.pathname &&
        !['/login', '/register', '/verify-email', '/forgot-password'].includes(state.from.pathname)
          ? `${state.from.pathname}${state.from.search ?? ''}`
          : '/dashboard';

      void navigate(destination, { replace: true });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to sign in. Please try again.');
      const mapped = mapValidationErrorsToForm(parsed, setError, ['email', 'password']);

      if (mapped) {
        return;
      }

      if (parsed.code === 'EMAIL_NOT_VERIFIED') {
        const emailFromDetails =
          parsed.details &&
          typeof parsed.details === 'object' &&
          'email' in parsed.details &&
          typeof (parsed.details as { email?: unknown }).email === 'string'
            ? (parsed.details as { email: string }).email
            : values.email;
        const maskedFromDetails =
          parsed.details &&
          typeof parsed.details === 'object' &&
          'maskedEmail' in parsed.details &&
          typeof (parsed.details as { maskedEmail?: unknown }).maskedEmail === 'string'
            ? (parsed.details as { maskedEmail: string }).maskedEmail
            : maskEmailAddress(emailFromDetails);

        dispatch(
          setPendingVerification({
            email: emailFromDetails,
            maskedEmail: maskedFromDetails,
            expiresAtMs: Date.now() + 10 * 60 * 1000,
            resendAvailableAtMs: Date.now(),
          }),
        );

        notifyInfo('Please verify your email address to continue.', {
          id: TOAST_IDS.AUTH_ACTION,
        });

        void navigate('/verify-email', {
          state: { email: emailFromDetails, maskedEmail: maskedFromDetails },
        });
        return;
      }

      if (
        parsed.status === 429 ||
        parsed.code === 'NETWORK_ERROR' ||
        parsed.code === 'TIMEOUT_ERROR' ||
        (parsed.status !== undefined && parsed.status >= 500)
      ) {
        notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
        return;
      }

      setFormError(parsed.message);
    }
  };

  return (
    <AuthFormCard
      badge="Welcome back"
      title="Sign in to Voxora"
      description="Access your live polling rooms and real-time discussions."
      footer={
        <p>
          New to Voxora?{' '}
          <Link to="/register" className="font-medium text-brand hover:underline">
            Create an account
          </Link>
        </p>
      }
    >
      <form
        noValidate
        onSubmit={(event) => void handleSubmit(onSubmit)(event)}
        className="space-y-4"
      >
        {formError ? (
          <div
            role="alert"
            className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
          >
            {formError}
          </div>
        ) : null}

        <FormField id="login-email" label="Email address" required error={errors.email?.message}>
          <Input
            id="login-email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            hasError={Boolean(errors.email)}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
            {...register('email')}
          />
        </FormField>

        <FormField id="login-password" label="Password" required error={errors.password?.message}>
          <PasswordInput
            id="login-password"
            autoComplete="current-password"
            placeholder="Enter your password"
            hasError={Boolean(errors.password)}
            aria-describedby={errors.password ? 'login-password-error' : undefined}
            {...register('password')}
          />
        </FormField>

        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm font-medium text-brand hover:underline">
            Forgot password?
          </Link>
        </div>

        <Button type="submit" className="w-full" disabled={isBusy}>
          {isBusy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthFormCard>
  );
}
