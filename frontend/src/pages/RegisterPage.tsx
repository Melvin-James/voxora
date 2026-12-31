import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { useAppDispatch } from '@/app/store/hooks';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { PasswordInput } from '@/components/atoms/PasswordInput';
import { FormField } from '@/components/molecules/FormField';
import { useRegisterMutation } from '@/features/auth/authApi';
import { setPendingVerification } from '@/features/auth/authSlice';
import { AuthFormCard } from '@/features/auth/components/AuthFormCard';
import { mapValidationErrorsToForm, parseApiError } from '@/features/auth/utils/apiError';
import {
  registerFormSchema,
  type RegisterFormValues,
} from '@/features/auth/validation/authSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';

export function RegisterPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [registerMutation, { isLoading }] = useRegisterMutation();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerFormSchema),
    mode: 'onBlur',
    defaultValues: {
      displayName: '',
      email: '',
      password: '',
      confirmPassword: '',
    },
  });

  const isBusy = isSubmitting || isLoading;

  const onSubmit = async (values: RegisterFormValues) => {
    setFormError(null);

    try {
      const response = await registerMutation(values).unwrap();
      const nowMs = Date.now();

      dispatch(
        setPendingVerification({
          email: response.data.email,
          maskedEmail: response.data.maskedEmail,
          expiresAtMs: nowMs + response.data.expiresInSeconds * 1000,
          resendAvailableAtMs: nowMs + response.data.resendCooldownSeconds * 1000,
        }),
      );

      notifySuccess('Verification code sent. Please check your email.', {
        id: TOAST_IDS.AUTH_ACTION,
      });

      void navigate('/verify-email', {
        state: {
          email: response.data.email,
          maskedEmail: response.data.maskedEmail,
        },
      });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to create your account. Please try again.');
      const mapped = mapValidationErrorsToForm(parsed, setError, [
        'displayName',
        'email',
        'password',
        'confirmPassword',
      ]);

      if (mapped) {
        return;
      }

      if (parsed.status === 409) {
        setFormError(parsed.message);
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
      badge="Create account"
      title="Join Voxora"
      description="Create your account and verify your email address with a one-time code."
      footer={
        <p>
          Already have a verified account?{' '}
          <Link to="/login" className="font-medium text-brand hover:underline">
            Sign in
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

        <FormField
          id="register-display-name"
          label="Display name"
          required
          error={errors.displayName?.message}
        >
          <Input
            id="register-display-name"
            type="text"
            autoComplete="name"
            placeholder="Alex Rivera"
            hasError={Boolean(errors.displayName)}
            aria-describedby={errors.displayName ? 'register-display-name-error' : undefined}
            {...register('displayName')}
          />
        </FormField>

        <FormField id="register-email" label="Email address" required error={errors.email?.message}>
          <Input
            id="register-email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            hasError={Boolean(errors.email)}
            aria-describedby={errors.email ? 'register-email-error' : undefined}
            {...register('email')}
          />
        </FormField>

        <FormField
          id="register-password"
          label="Password"
          required
          hint="8+ characters with uppercase, lowercase, number, and special character."
          error={errors.password?.message}
        >
          <PasswordInput
            id="register-password"
            autoComplete="new-password"
            placeholder="Create a strong password"
            hasError={Boolean(errors.password)}
            aria-describedby={
              errors.password ? 'register-password-error' : 'register-password-hint'
            }
            {...register('password')}
          />
        </FormField>

        <FormField
          id="register-confirm-password"
          label="Confirm password"
          required
          error={errors.confirmPassword?.message}
        >
          <PasswordInput
            id="register-confirm-password"
            autoComplete="new-password"
            placeholder="Re-enter your password"
            hasError={Boolean(errors.confirmPassword)}
            aria-describedby={
              errors.confirmPassword ? 'register-confirm-password-error' : undefined
            }
            {...register('confirmPassword')}
          />
        </FormField>

        <Button type="submit" className="w-full" disabled={isBusy}>
          {isBusy ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthFormCard>
  );
}
